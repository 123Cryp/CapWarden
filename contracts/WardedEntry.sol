// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {IMorphoVault, IVaultFactory} from "./IMorphoVault.sol";

interface IGuardianSeat {
    function FACTORY() external view returns (IVaultFactory);
    function mandateCount(address vault) external view returns (uint256);
}

/// @title WardedEntry
/// @notice Example consumer. It lets a depositor enter a vault only while CapWarden really guards it, and leave a
/// standing order to exit as soon as somebody starts to change that. It never keeps assets or shares.
contract WardedEntry {
    struct ExitOrder {
        bool active;
        uint64 minTimelock;
        uint64 mandates;
        uint256 minAssetsPerShare;
    }

    /// @notice Morpho Vault V1.1 allows a timelock of zero, which leaves no time for any veto.
    uint256 public constant LOWEST_TIMELOCK = 1 days;
    uint256 public constant ONE_SHARE = 1e18;

    address public immutable CAPWARDEN;
    mapping(address => mapping(address => ExitOrder)) public exitOrders;
    bool private entered;

    event Entered(address indexed user, address indexed vault, uint256 assets, uint256 shares);
    event ExitOrderSet(address indexed user, address indexed vault, uint256 minTimelock, uint256 minAssetsPerShare);
    event ExitOrderCancelled(address indexed user, address indexed vault);
    event Exited(address indexed user, address indexed vault, uint256 shares, uint256 assets);

    error NotWarded();
    error StillWarded();
    error TimelockTooShort();
    error NoOrder();
    error NothingToExit();
    error PriceTooLow();
    error TokenCallFailed();
    error Reentered();

    modifier once() {
        if (entered) revert Reentered();
        entered = true;
        _;
        entered = false;
    }

    constructor(address capWarden) {
        CAPWARDEN = capWarden;
    }

    /// @notice True while CapWarden holds the seat, nobody is replacing it, the timelock is and stays at least
    /// `minTimelock`, and exactly `mandates` mandate versions exist. A depositor passes the count they have read, so a
    /// newer mandate, which could be looser, counts as a change.
    function isWarded(address vault, uint256 minTimelock, uint256 mandates) public view returns (bool) {
        IGuardianSeat warden = IGuardianSeat(CAPWARDEN);
        if (!warden.FACTORY().isMetaMorpho(vault)) return false;
        if (mandates == 0 || warden.mandateCount(vault) != mandates) return false;
        IMorphoVault v = IMorphoVault(vault);
        (, uint64 guardianChangesAt) = v.pendingGuardian();
        (uint192 nextTimelock, uint64 timelockChangesAt) = v.pendingTimelock();
        return v.guardian() == CAPWARDEN && guardianChangesAt == 0 && v.timelock() >= minTimelock
            && (timelockChangesAt == 0 || nextTimelock >= minTimelock);
    }

    function deposit(address vault, uint256 assets, uint256 minShares, uint256 minTimelock, uint256 mandates)
        external
        once
        returns (uint256 shares)
    {
        if (minTimelock < LOWEST_TIMELOCK) revert TimelockTooShort();
        if (!isWarded(vault, minTimelock, mandates)) revert NotWarded();
        // An order from an earlier stay that would already be due must not push the user out of this new one.
        ExitOrder memory old = exitOrders[msg.sender][vault];
        if (old.active && !isWarded(vault, old.minTimelock, old.mandates)) {
            delete exitOrders[msg.sender][vault];
            emit ExitOrderCancelled(msg.sender, vault);
        }
        address asset = IMorphoVault(vault).asset();
        _call(asset, abi.encodeWithSignature("transferFrom(address,address,uint256)", msg.sender, address(this), assets));
        _call(asset, abi.encodeWithSignature("approve(address,uint256)", vault, assets));
        shares = IMorphoVault(vault).deposit(assets, msg.sender);
        if (shares < minShares) revert PriceTooLow();
        emit Entered(msg.sender, vault, assets, shares);
    }

    /// @notice Asks for an exit once the vault stops being warded. Needs an allowance on the vault's shares.
    function setExitOrder(address vault, uint256 minTimelock, uint256 mandates, uint256 minAssetsPerShare) external {
        if (minTimelock < LOWEST_TIMELOCK) revert TimelockTooShort();
        // An order that could be carried out at once is a mistake, for example after a mandate the user has not read.
        if (!isWarded(vault, minTimelock, mandates)) revert NotWarded();
        exitOrders[msg.sender][vault] = ExitOrder(true, uint64(minTimelock), uint64(mandates), minAssetsPerShare);
        emit ExitOrderSet(msg.sender, vault, minTimelock, minAssetsPerShare);
    }

    function cancelExitOrder(address vault) external {
        delete exitOrders[msg.sender][vault];
        emit ExitOrderCancelled(msg.sender, vault);
    }

    /// @notice Anyone may carry out a user's order. The assets go straight to that user.
    /// If the vault cannot pay everything now, the order stays active for the rest. After a full exit it ends, so the
    /// user can come back on their own terms.
    function exitFor(address user, address vault) external once returns (uint256 assets) {
        ExitOrder memory order = exitOrders[user][vault];
        if (!order.active) revert NoOrder();
        if (isWarded(vault, order.minTimelock, order.mandates)) revert StillWarded();
        IMorphoVault v = IMorphoVault(vault);
        uint256 shares = v.maxRedeem(user);
        uint256 allowed = v.allowance(user, address(this));
        if (shares > allowed) shares = allowed;
        if (shares == 0) revert NothingToExit();
        assets = v.redeem(shares, user, user);
        if (assets * ONE_SHARE < order.minAssetsPerShare * shares) revert PriceTooLow();
        // Morpho rounds maxRedeem down, so a full exit can leave dust worth no more than one unit of the asset.
        if (v.convertToAssets(v.balanceOf(user)) <= 1) delete exitOrders[user][vault];
        emit Exited(user, vault, shares, assets);
    }

    function _call(address token, bytes memory data) private {
        (bool ok, bytes memory out) = token.call(data);
        if (!ok || token.code.length == 0 || (out.length != 0 && !abi.decode(out, (bool)))) revert TokenCallFailed();
    }
}
