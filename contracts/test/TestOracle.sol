// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

/// @title TestOracle
/// @notice A fixed price for test networks, scaled by 1e36 as Morpho Blue expects.
contract TestOracle {
    uint256 public immutable price;

    constructor(uint256 price_) {
        price = price_;
    }
}
