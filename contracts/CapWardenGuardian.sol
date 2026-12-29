// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {IMorphoReader, IMorphoVault, IVaultFactory, MarketParams} from "./IMorphoVault.sol";

/// @title CapWardenGuardian
/// @notice Sits in the guardian seat of Morpho Vault V1.1 vaults.
/// It can do one thing to a vault: revoke a pending supply cap that the CapWarden court ruled a violation.
/// It holds no money and has no owner. It cannot block a new guardian or a timelock change.
contract CapWardenGuardian {
    enum State {
        None,
        Open,
        Vetoed,
        Cleared,
        Unclear,
        Stale
    }

    /// @dev Tells the court which address to look for on issuer pages when `token` is a test copy of a real token.
    struct StandIn {
        address token;
        address issuerAddress;
    }

    struct Mandate {
        uint64 publishedAt;
        uint256 maxLltv;
        uint256 maxCap;
        address[] oracles;
        address[] irms;
        address[] allowedCollateral;
        address[] bannedCollateral;
        string collateralClass;
        string[] hosts;
        StandIn[] standIns;
    }

    struct Case {
        address vault;
        uint64 validAt;
        State state;
        uint8 outcome;
        bytes32 marketId;
        uint192 cap;
        uint32 round;
        uint16 version;
        uint64 openedAt;
        uint64 ruledAt;
        address opener;
        uint32 breach;
    }

    uint256 public constant VETO_HARD = 1;
    uint256 public constant VETO_SOFT = 2;
    uint256 public constant CLEARED = 3;
    uint256 public constant UNCLEAR = 4;

    uint256 public constant BREACH_LLTV = 1;
    uint256 public constant BREACH_ORACLE = 2;
    uint256 public constant BREACH_IRM = 4;
    uint256 public constant BREACH_CAP = 8;
    uint256 public constant BREACH_BANNED = 16;
    uint256 public constant BREACH_NOT_ALLOWED = 32;

    /// @notice The longest timelock Morpho Vault V1.1 permits. A new mandate version binds only caps that take
    /// effect later than this after its publication, so it was public before any such cap could be submitted.
    uint256 public constant MANDATE_NOTICE = 14 days;
    uint256 public constant CASE_TIMEOUT = 3 days;
    uint256 public constant MAX_LIST = 16;
    uint256 public constant MAX_HOSTS = 8;
    uint256 public constant MAX_CLASS_BYTES = 600;
    uint256 public constant MAX_URL_BYTES = 300;
    uint256 public constant MAX_PAGE = 50;
    uint256 private constant SYMBOL_BYTES = 256;

    IVaultFactory public immutable FACTORY;
    address public immutable DEPLOYER;
    address public court;

    address[] private vaults;
    mapping(address => Mandate[]) private mandates;
    uint256[] private caseIds;
    mapping(uint256 => Case) private cases;
    mapping(uint256 => string) private identityUrls;
    mapping(uint256 => string) private classUrls;
    mapping(State => uint256) private stateCount;
    /// @dev Rulings of each kind for one submission. They only grow, so a new round cannot hide a warning.
    mapping(bytes32 => mapping(uint256 => uint256)) private rulingsOf;

    event CourtSet(address indexed court);
    event MandatePublished(address indexed vault, uint256 version, uint256 bindsAfter);
    event CaseOpened(
        uint256 indexed caseId, address indexed vault, bytes32 indexed marketId, uint256 round, address opener
    );
    event Ruled(uint256 indexed caseId, uint256 round, uint256 outcome, uint256 breach);
    event RulingIgnored(uint256 indexed caseId, uint256 round, uint256 outcome);
    event CapRevoked(uint256 indexed caseId, address indexed vault, bytes32 indexed marketId, uint256 cap);
    event CaseStale(uint256 indexed caseId, uint256 round);

    error NotDeployer();
    error CourtAlreadySet();
    error CourtNotSet();
    error NotCourt();
    error BadConfig();
    error UnknownVault();
    error NotVaultOwner();
    error BadMandate();
    error BadHost();
    error TooSoon();
    error NoMandate();
    error NotGuardian();
    error NoPendingCap();
    error UnknownMarket();
    error EvidenceRequired();
    error EvidenceNotNeeded();
    error EvidenceNotAllowed();
    error AlreadyRuled();
    error StillOpen();

    constructor(address factory) {
        if (factory.code.length == 0) revert BadConfig();
        FACTORY = IVaultFactory(factory);
        DEPLOYER = msg.sender;
    }

    /// @notice One time only. After this nobody, the deployer included, can change who rules.
    function setCourt(address court_) external {
        if (msg.sender != DEPLOYER) revert NotDeployer();
        if (court != address(0)) revert CourtAlreadySet();
        if (court_ == address(0)) revert BadConfig();
        court = court_;
        emit CourtSet(court_);
    }

    /* MANDATE */

    /// @notice Publishes the next version of a vault's mandate. Versions are never edited or removed.
    /// @dev The first version binds at once. Every later one binds as described at MANDATE_NOTICE.
    function publishMandate(address vault, Mandate calldata input) external returns (uint256 version) {
        if (!FACTORY.isMetaMorpho(vault)) revert UnknownVault();
        if (msg.sender != IMorphoVault(vault).owner()) revert NotVaultOwner();
        Mandate[] storage list = mandates[vault];
        version = list.length;
        // One version can be waiting at a time, which also bounds the search in versionFor.
        if (version > 1 && block.timestamp <= list[version - 1].publishedAt + MANDATE_NOTICE) revert TooSoon();
        _checkMandate(input);
        if (version == 0) vaults.push(vault);

        Mandate storage m = list.push();
        m.publishedAt = uint64(block.timestamp);
        m.maxLltv = input.maxLltv;
        m.maxCap = input.maxCap;
        m.oracles = input.oracles;
        m.irms = input.irms;
        m.allowedCollateral = input.allowedCollateral;
        m.bannedCollateral = input.bannedCollateral;
        m.collateralClass = input.collateralClass;
        for (uint256 i; i < input.hosts.length; ++i) {
            m.hosts.push(input.hosts[i]);
        }
        for (uint256 i; i < input.standIns.length; ++i) {
            m.standIns.push(input.standIns[i]);
        }
        emit MandatePublished(vault, version, version == 0 ? 0 : block.timestamp + MANDATE_NOTICE);
    }

    function _checkMandate(Mandate calldata m) private pure {
        uint256 classBytes = bytes(m.collateralClass).length;
        if (
            m.maxLltv == 0 || m.maxLltv >= 1e18 || m.maxCap == 0 || m.oracles.length > MAX_LIST
                || m.irms.length > MAX_LIST || m.allowedCollateral.length > MAX_LIST
                || m.bannedCollateral.length > MAX_LIST || m.standIns.length > MAX_LIST || m.hosts.length > MAX_HOSTS
                || classBytes > MAX_CLASS_BYTES || (classBytes == 0) != (m.hosts.length == 0)
        ) revert BadMandate();
        // The court reads this text as strict UTF-8. Plain ASCII also leaves no room for hidden characters.
        if (!_printable(bytes(m.collateralClass))) revert BadMandate();
        for (uint256 i; i < m.hosts.length; ++i) {
            if (!_validHost(bytes(m.hosts[i]))) revert BadHost();
        }
        for (uint256 i; i < m.standIns.length; ++i) {
            if (m.standIns[i].token == address(0) || m.standIns[i].issuerAddress == address(0)) revert BadMandate();
            for (uint256 j; j < i; ++j) {
                if (m.standIns[i].token == m.standIns[j].token) revert BadMandate();
            }
        }
    }

    /// @notice The version that binds a cap taking effect at `validAt`.
    function versionFor(address vault, uint256 validAt) public view returns (uint256 version) {
        Mandate[] storage list = mandates[vault];
        version = list.length;
        if (version == 0) revert NoMandate();
        --version;
        while (version > 0 && validAt <= list[version].publishedAt + MANDATE_NOTICE) --version;
    }

    /* HARD RULES */

    /// @notice Every hard rule that a cap would break, as a bit mask. Zero means none.
    /// @dev A market without collateral cannot be borrowed from. Morpho vaults use one to hold idle funds.
    function hardBreach(address vault, uint256 version, bytes32 marketId, uint256 cap)
        public
        view
        returns (uint256 breach, bool idle)
    {
        if (version >= mandates[vault].length) revert NoMandate();
        Mandate storage m = mandates[vault][version];
        MarketParams memory p = _market(vault, marketId);
        if (p.collateralToken == address(0)) return (0, true);
        if (p.lltv > m.maxLltv) breach |= BREACH_LLTV;
        if (m.oracles.length != 0 && !_has(m.oracles, p.oracle)) breach |= BREACH_ORACLE;
        if (m.irms.length != 0 && !_has(m.irms, p.irm)) breach |= BREACH_IRM;
        if (cap > m.maxCap) breach |= BREACH_CAP;
        if (_has(m.bannedCollateral, p.collateralToken)) breach |= BREACH_BANNED;
        if (m.allowedCollateral.length != 0 && !_has(m.allowedCollateral, p.collateralToken)) {
            breach |= BREACH_NOT_ALLOWED;
        }
    }

    /// @notice "Check this cap": what would happen to a cap submitted now. Costs nothing to call.
    function previewCap(address vault, bytes32 marketId, uint256 cap)
        external
        view
        returns (uint256 version, uint256 breach, bool idle, bool needsEvidence, uint256 validAt)
    {
        if (!FACTORY.isMetaMorpho(vault)) revert UnknownVault();
        validAt = block.timestamp + IMorphoVault(vault).timelock();
        version = versionFor(vault, validAt);
        (breach, idle) = hardBreach(vault, version, marketId, cap);
        needsEvidence = _needsEvidence(vault, version, breach, idle);
    }

    /* CASES */

    /// @notice One trailing slash is ignored, because a link with and without it opens the same page.
    function caseIdOf(
        address vault,
        bytes32 marketId,
        uint256 cap,
        uint256 validAt,
        string memory identityUrl,
        string memory classUrl
    ) public pure returns (uint256) {
        return uint256(
            keccak256(abi.encode(vault, marketId, cap, validAt, _withoutSlash(identityUrl), _withoutSlash(classUrl)))
        );
    }

    /// @notice Opens a case for the cap that is pending right now. Anyone may call this.
    /// @dev Each pair of evidence pages is its own case, so nobody can use up another person's evidence.
    /// Opening an open case again changes nothing. An unclear or stale case can be opened for another round,
    /// and so can a vetoed one if the very same cap was submitted again.
    /// @param identityUrl The issuer page that shows the collateral's address. Empty if no evidence is needed.
    /// @param classUrl The page of the same issuer that says what the collateral is.
    function openCase(address vault, bytes32 marketId, string calldata identityUrl, string calldata classUrl)
        external
        returns (uint256 caseId)
    {
        if (court == address(0)) revert CourtNotSet();
        if (!FACTORY.isMetaMorpho(vault)) revert UnknownVault();
        if (IMorphoVault(vault).guardian() != address(this)) revert NotGuardian();
        (uint192 cap, uint64 validAt) = IMorphoVault(vault).pendingCap(marketId);
        if (validAt == 0) revert NoPendingCap();
        uint256 version = versionFor(vault, validAt);
        (uint256 breach, bool idle) = hardBreach(vault, version, marketId, cap);
        if (_needsEvidence(vault, version, breach, idle)) {
            if (bytes(identityUrl).length == 0 || bytes(classUrl).length == 0) revert EvidenceRequired();
            if (!_sameAllowedHost(mandates[vault][version].hosts, bytes(identityUrl), bytes(classUrl))) {
                revert EvidenceNotAllowed();
            }
        } else if (bytes(identityUrl).length != 0 || bytes(classUrl).length != 0) {
            revert EvidenceNotNeeded();
        }

        caseId = caseIdOf(vault, marketId, cap, validAt, identityUrl, classUrl);
        Case storage c = cases[caseId];
        if (c.state == State.Open) return caseId;
        // A vetoed cap that is pending again was submitted again. With a shorter timelock the repeat can reach the same
        // `validAt` and so the same case, which must stay open to a second veto.
        if (c.state == State.Cleared) revert AlreadyRuled();
        if (c.state == State.None) {
            c.vault = vault;
            c.marketId = marketId;
            c.cap = cap;
            c.validAt = validAt;
            c.version = uint16(version);
            c.breach = uint32(breach);
            identityUrls[caseId] = identityUrl;
            classUrls[caseId] = classUrl;
            caseIds.push(caseId);
        }
        // A case that was never ruled keeps its round, so closing and reopening it cannot cancel a ruling in flight.
        if (c.state != State.Stale) c.round += 1;
        c.openedAt = uint64(block.timestamp);
        c.ruledAt = 0;
        c.opener = msg.sender;
        _move(c, State.Open);
        emit CaseOpened(caseId, vault, marketId, c.round, msg.sender);
    }

    /// @notice Receives the court's ruling. It never reverts for the court, so one case cannot hold up another.
    function rule(uint256 caseId, uint256 round, uint256 outcome, uint256 breach) external {
        if (msg.sender != court) revert NotCourt();
        Case storage c = cases[caseId];
        // A stale mark is provisional. If the same cap is still pending, a ruling for the same round still counts.
        bool awaiting = c.state == State.Open || (c.state == State.Stale && c.ruledAt == 0);
        if (
            !awaiting || round != c.round || outcome < VETO_HARD || outcome > UNCLEAR
                || (outcome == VETO_HARD) != (c.breach != 0) || breach != c.breach
        ) {
            emit RulingIgnored(caseId, round, outcome);
            return;
        }
        if (!_isLive(c)) {
            emit RulingIgnored(caseId, round, outcome);
            _markStale(caseId, c);
            return;
        }
        c.outcome = uint8(outcome);
        c.ruledAt = uint64(block.timestamp);
        rulingsOf[_submission(c.vault, c.marketId, c.cap, c.validAt)][outcome] += 1;
        emit Ruled(caseId, round, outcome, breach);
        if (outcome == CLEARED) {
            _move(c, State.Cleared);
        } else if (outcome == UNCLEAR) {
            _move(c, State.Unclear);
        } else {
            _move(c, State.Vetoed);
            emit CapRevoked(caseId, c.vault, c.marketId, c.cap);
            IMorphoVault(c.vault).revokePendingCap(c.marketId);
        }
    }

    /// @notice Anyone may close an open case once its cap is no longer pending, or when no ruling came in time.
    function closeCase(uint256 caseId) external {
        Case storage c = cases[caseId];
        if (c.state != State.Open) revert AlreadyRuled();
        if (_isLive(c) && block.timestamp <= c.openedAt + CASE_TIMEOUT) revert StillOpen();
        _markStale(caseId, c);
    }

    /// @dev True only while the vault still holds the very submission this case was opened for.
    function _isLive(Case storage c) private view returns (bool) {
        if (IMorphoVault(c.vault).guardian() != address(this)) return false;
        (uint192 cap, uint64 validAt) = IMorphoVault(c.vault).pendingCap(c.marketId);
        return validAt != 0 && validAt == c.validAt && cap == c.cap;
    }

    function _markStale(uint256 caseId, Case storage c) private {
        if (c.state == State.Stale) return;
        _move(c, State.Stale);
        emit CaseStale(caseId, c.round);
    }

    function _move(Case storage c, State next) private {
        if (c.state != State.None) stateCount[c.state] -= 1;
        stateCount[next] += 1;
        c.state = next;
    }

    /* VIEWS FOR THE COURT */

    function caseState(uint256 caseId) external view returns (uint256) {
        return uint256(cases[caseId].state);
    }

    function caseRound(uint256 caseId) external view returns (uint256) {
        return cases[caseId].round;
    }

    function caseLive(uint256 caseId) external view returns (uint256) {
        Case storage c = cases[caseId];
        return c.vault != address(0) && _isLive(c) ? 1 : 0;
    }

    /// @notice Read again from Morpho at ruling time instead of trusting the value stored at opening.
    function caseBreach(uint256 caseId) external view returns (uint256 breach) {
        Case storage c = cases[caseId];
        (breach,) = hardBreach(c.vault, c.version, c.marketId, c.cap);
    }

    function caseNeedsEvidence(uint256 caseId) external view returns (uint256) {
        Case storage c = cases[caseId];
        (uint256 breach, bool idle) = hardBreach(c.vault, c.version, c.marketId, c.cap);
        return _needsEvidence(c.vault, c.version, breach, idle) ? 1 : 0;
    }

    function caseClass(uint256 caseId) external view returns (string memory) {
        Case storage c = cases[caseId];
        return mandates[c.vault][c.version].collateralClass;
    }

    function caseHosts(uint256 caseId) external view returns (string memory joined) {
        Case storage c = cases[caseId];
        string[] storage hosts = mandates[c.vault][c.version].hosts;
        for (uint256 i; i < hosts.length; ++i) {
            joined = i == 0 ? hosts[i] : string.concat(joined, ",", hosts[i]);
        }
    }

    function caseIdentityUrl(uint256 caseId) external view returns (string memory) {
        return identityUrls[caseId];
    }

    function caseClassUrl(uint256 caseId) external view returns (string memory) {
        return classUrls[caseId];
    }

    /// @notice The address that must appear on the issuer's page.
    function caseIssuerAddress(uint256 caseId) external view returns (uint256) {
        Case storage c = cases[caseId];
        address token = _market(c.vault, c.marketId).collateralToken;
        StandIn[] storage standIns = mandates[c.vault][c.version].standIns;
        for (uint256 i; i < standIns.length; ++i) {
            if (standIns[i].token == token) return uint160(standIns[i].issuerAddress);
        }
        return uint160(token);
    }

    function caseSymbol(uint256 caseId) external view returns (string memory) {
        Case storage c = cases[caseId];
        return symbolOf(_market(c.vault, c.marketId).collateralToken);
    }

    /// @notice A token symbol, or an empty string if the token has none that is short, printable ASCII. A hostile token
    /// cannot make this revert, and cannot return text that the court is unable to decode.
    function symbolOf(address token) public view returns (string memory) {
        bytes memory out = new bytes(SYMBOL_BYTES);
        bytes memory input = hex"95d89b41";
        uint256 size;
        bool ok;
        assembly ("memory-safe") {
            ok := staticcall(200000, token, add(input, 32), 4, add(out, 32), SYMBOL_BYTES)
            size := returndatasize()
        }
        if (!ok || size < 32) return "";
        uint256 start;
        uint256 length;
        if (size == 32) {
            // Old tokens such as MKR return bytes32.
            while (length < 32 && out[length] != 0) ++length;
        } else {
            uint256 offset;
            assembly ("memory-safe") {
                offset := mload(add(out, 32))
                length := mload(add(out, 64))
            }
            if (offset != 32 || length > SYMBOL_BYTES - 64 || size < 64 + length) return "";
            start = 64;
        }
        bytes memory symbol = new bytes(length);
        for (uint256 i; i < length; ++i) {
            symbol[i] = out[start + i];
        }
        return _printable(symbol) ? string(symbol) : "";
    }

    /* VIEWS FOR PAGES AND KEEPERS */

    function getCase(uint256 caseId)
        external
        view
        returns (Case memory c, string memory identityUrl, string memory classUrl, bool live)
    {
        c = cases[caseId];
        identityUrl = identityUrls[caseId];
        classUrl = classUrls[caseId];
        live = c.vault != address(0) && _isLive(cases[caseId]);
    }

    /// @notice What the court has said about the cap that is pending now, whatever happened to its cases since.
    function pendingRulings(address vault, bytes32 marketId)
        external
        view
        returns (uint256 cap, uint256 validAt, uint256 cleared, uint256 unclear)
    {
        (cap, validAt) = IMorphoVault(vault).pendingCap(marketId);
        bytes32 key = _submission(vault, marketId, cap, validAt);
        cleared = rulingsOf[key][CLEARED];
        unclear = rulingsOf[key][UNCLEAR];
    }

    /// @notice Newest first, at most MAX_PAGE at a time.
    function listCases(uint256 offset, uint256 limit) external view returns (uint256 total, uint256[] memory ids) {
        total = caseIds.length;
        ids = new uint256[](_pageSize(total, offset, limit));
        for (uint256 i; i < ids.length; ++i) {
            ids[i] = caseIds[total - 1 - offset - i];
        }
    }

    function listVaults(uint256 offset, uint256 limit) external view returns (uint256 total, address[] memory page) {
        total = vaults.length;
        page = new address[](_pageSize(total, offset, limit));
        for (uint256 i; i < page.length; ++i) {
            page[i] = vaults[total - 1 - offset - i];
        }
    }

    function mandateCount(address vault) external view returns (uint256) {
        return mandates[vault].length;
    }

    function getMandate(address vault, uint256 version) external view returns (Mandate memory) {
        if (version >= mandates[vault].length) revert NoMandate();
        return mandates[vault][version];
    }

    /// @notice What a depositor should know about the seat, including a planned replacement of CapWarden.
    function seat(address vault)
        external
        view
        returns (
            bool seated,
            uint256 timelock,
            address pendingGuardian,
            uint256 guardianChangesAt,
            uint256 pendingTimelock,
            uint256 timelockChangesAt
        )
    {
        IMorphoVault v = IMorphoVault(vault);
        seated = v.guardian() == address(this);
        timelock = v.timelock();
        (pendingGuardian, guardianChangesAt) = v.pendingGuardian();
        (pendingTimelock, timelockChangesAt) = v.pendingTimelock();
    }

    /// @notice Every case is in exactly one state. `balanced` is false if that ever stops being true.
    function accounting()
        external
        view
        returns (
            uint256 total,
            uint256 open,
            uint256 vetoed,
            uint256 cleared,
            uint256 unclear,
            uint256 stale,
            bool balanced
        )
    {
        total = caseIds.length;
        open = stateCount[State.Open];
        vetoed = stateCount[State.Vetoed];
        cleared = stateCount[State.Cleared];
        unclear = stateCount[State.Unclear];
        stale = stateCount[State.Stale];
        balanced = total == open + vetoed + cleared + unclear + stale;
    }

    /* INTERNAL HELPERS */

    function _submission(address vault, bytes32 marketId, uint256 cap, uint256 validAt) private pure returns (bytes32) {
        return keccak256(abi.encode(vault, marketId, cap, validAt));
    }

    function _withoutSlash(string memory url) private pure returns (string memory) {
        bytes memory u = bytes(url);
        if (u.length == 0 || u[u.length - 1] != "/") return url;
        bytes memory out = new bytes(u.length - 1);
        for (uint256 i; i < out.length; ++i) {
            out[i] = u[i];
        }
        return string(out);
    }

    function _printable(bytes memory text) private pure returns (bool) {
        for (uint256 i; i < text.length; ++i) {
            if (text[i] < 0x20 || text[i] > 0x7e) return false;
        }
        return true;
    }

    function _market(address vault, bytes32 marketId) private view returns (MarketParams memory p) {
        p = IMorphoReader(IMorphoVault(vault).MORPHO()).idToMarketParams(marketId);
        if (p.loanToken == address(0)) revert UnknownMarket();
    }

    function _needsEvidence(address vault, uint256 version, uint256 breach, bool idle) private view returns (bool) {
        return breach == 0 && !idle && bytes(mandates[vault][version].collateralClass).length != 0;
    }

    function _has(address[] storage list, address wanted) private view returns (bool) {
        for (uint256 i; i < list.length; ++i) {
            if (list[i] == wanted) return true;
        }
        return false;
    }

    function _pageSize(uint256 total, uint256 offset, uint256 limit) private pure returns (uint256 size) {
        if (offset >= total) return 0;
        size = total - offset;
        if (size > limit) size = limit;
        if (size > MAX_PAGE) size = MAX_PAGE;
    }

    /// @dev Lower-case letters, digits, dots and hyphens; two labels or more; no empty label. The last label starts with
    /// a letter and has two characters or more, so neither a decimal nor a hexadecimal IP address passes.
    /// Four short numbers in a row are refused as well: public name services such as nip.io turn a name like
    /// 10-0-0-1.nip.io into that address, which would point the validators' browsers at their own network.
    function _validHost(bytes calldata h) private pure returns (bool) {
        if (h.length < 4 || h.length > 100) return false;
        uint256 labels = 1;
        uint256 labelStart;
        uint256 numbers;
        uint256 digits;
        for (uint256 i; i < h.length; ++i) {
            bytes1 ch = h[i];
            if (ch >= "0" && ch <= "9") {
                ++digits;
                continue;
            }
            numbers = digits == 0 || digits > 3 ? 0 : numbers + 1;
            if (numbers == 4) return false;
            digits = 0;
            if (ch == ".") {
                if (i == labelStart || h[i - 1] == "-") return false;
                ++labels;
                labelStart = i + 1;
            } else if (ch == "-") {
                if (i == labelStart) return false;
            } else if (ch < "a" || ch > "z") {
                return false;
            } else {
                numbers = 0;
            }
        }
        return labels > 1 && labelStart + 1 < h.length && h[labelStart] >= "a" && h[h.length - 1] != "-";
    }

    function _sameAllowedHost(string[] storage hosts, bytes calldata a, bytes calldata b) private view returns (bool) {
        if (!_plainUrl(a) || !_plainUrl(b)) return false;
        for (uint256 i; i < hosts.length; ++i) {
            bytes memory prefix = abi.encodePacked("https://", hosts[i], "/");
            if (_startsWith(a, prefix) && _startsWith(b, prefix)) return true;
        }
        return false;
    }

    /// @dev Printable ASCII only, without the characters that could hide user info, a query or another path. Capital
    /// letters and empty or dotted path segments are refused, because many sites open the same page for them, and a
    /// page with many spellings could be judged again and again.
    function _plainUrl(bytes calldata u) private pure returns (bool) {
        if (u.length > MAX_URL_BYTES) return false;
        for (uint256 i; i < u.length; ++i) {
            bytes1 ch = u[i];
            bool ok = (ch >= "a" && ch <= "z") || (ch >= "0" && ch <= "9") || ch == "-" || ch == "_"
                || ch == "." || ch == "/" || ch == "~" || (ch == ":" && i == 5);
            if (!ok) return false;
            if (ch == "." && i != 0 && (u[i - 1] == "." || u[i - 1] == "/")) return false;
            if (ch == "/" && i > 7 && u[i - 1] == "/") return false;
        }
        return true;
    }

    function _startsWith(bytes calldata text, bytes memory prefix) private pure returns (bool) {
        return text.length >= prefix.length && keccak256(text[:prefix.length]) == keccak256(prefix);
    }
}
