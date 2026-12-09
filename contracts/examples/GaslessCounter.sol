// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import {ERC2771Context} from "@openzeppelin/contracts/metatx/ERC2771Context.sol";

/// @notice Permissionless example recipient; events identify the ERC-2771 end user.
contract GaslessCounter is ERC2771Context {
    error InvalidForwarder();
    /// @notice Current counter value.
    uint256 public value;
    event ValueChanged(address indexed sender, uint256 previousValue, uint256 newValue);

    constructor(address trustedForwarder_) ERC2771Context(trustedForwarder_) {
        if (trustedForwarder_ == address(0)) revert InvalidForwarder();
    }

    /// @notice Increment the counter and emit the actual end-user address.
    function increment() external {
        uint256 previous = value;
        value = previous + 1;
        emit ValueChanged(_msgSender(), previous, value);
    }

    /// @notice Set the counter and emit the actual end-user address.
    function setValue(uint256 newValue) external {
        uint256 previous = value;
        value = newValue;
        emit ValueChanged(_msgSender(), previous, newValue);
    }
}
