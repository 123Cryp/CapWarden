// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

struct MarketParams {
    address loanToken;
    address collateralToken;
    address oracle;
    address irm;
    uint256 lltv;
}

/// @notice The part of Morpho Blue that CapWarden reads.
interface IMorphoReader {
    function idToMarketParams(bytes32 id) external view returns (MarketParams memory);
}

/// @notice The part of Morpho Vault V1.1 that CapWarden and its consumer use.
interface IMorphoVault {
    function MORPHO() external view returns (address);
    function owner() external view returns (address);
    function curator() external view returns (address);
    function guardian() external view returns (address);
    function timelock() external view returns (uint256);
    function pendingCap(bytes32 id) external view returns (uint192 value, uint64 validAt);
    function pendingGuardian() external view returns (address value, uint64 validAt);
    function pendingTimelock() external view returns (uint192 value, uint64 validAt);
    function revokePendingCap(bytes32 id) external;

    function asset() external view returns (address);
    function balanceOf(address account) external view returns (uint256);
    function allowance(address owner, address spender) external view returns (uint256);
    function maxRedeem(address owner) external view returns (uint256);
    function convertToAssets(uint256 shares) external view returns (uint256);
    function deposit(uint256 assets, address receiver) external returns (uint256 shares);
    function redeem(uint256 shares, address receiver, address owner) external returns (uint256 assets);
}

interface IVaultFactory {
    function isMetaMorpho(address vault) external view returns (bool);
}
