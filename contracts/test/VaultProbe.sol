// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

/// @title VaultProbe
/// @notice Used by the preflight with eth_call only. Its constructor creates a token and a vault inside a simulated
/// deployment and returns the vault's runtime code, so limits show up before anything is paid for.
contract VaultProbe {
    constructor(bytes memory tokenCode, bytes memory vaultCode, address morpho) {
        address token = _create(tokenCode);
        address vault = _create(
            abi.encodePacked(vaultCode, abi.encode(address(this), morpho, uint256(1 days), token, "Probe", "PRB"))
        );
        bytes memory out = vault.code;
        assembly ("memory-safe") {
            return(add(out, 32), mload(out))
        }
    }

    function _create(bytes memory code) private returns (address made) {
        assembly ("memory-safe") {
            made := create(0, add(code, 32), mload(code))
            if iszero(made) {
                returndatacopy(0, 0, returndatasize())
                revert(0, returndatasize())
            }
        }
    }
}
