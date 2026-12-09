// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import {Script} from "forge-std/Script.sol";
import {console2} from "forge-std/console2.sol";
import {SponsorRegistry} from "../SponsorRegistry.sol";
import {SponsorVault} from "../SponsorVault.sol";
import {QuotaGuard} from "../QuotaGuard.sol";
import {SessionManager} from "../SessionManager.sol";
import {QMSForwarder} from "../QMSForwarder.sol";
import {GaslessCounter} from "../examples/GaslessCounter.sol";

/// @notice Deploy and wire the QMS Gas Station using PRIVATE_KEY, optional OWNER and ALLOW_ANY_CHAIN.
/// @dev OWNER defaults to the broadcasting account. A different OWNER is nominated using
/// Ownable2Step after wiring and MUST accept ownership on each of the five admin contracts.
/// No private key is hardcoded or logged. This source does not execute itself.
contract DeployQMSGasStation is Script {
    error WrongChain(uint256 actualChainId);
    error InvalidOwner();

    struct Deployment {
        SponsorRegistry registry;
        SponsorVault vault;
        QuotaGuard quotaGuard;
        SessionManager sessionManager;
        QMSForwarder forwarder;
        GaslessCounter counter;
    }

    /// @notice Broadcast deployment and one-time wiring; nominate a distinct OWNER for two-step acceptance.
    function run() external returns (Deployment memory d) {
        if (block.chainid != 19480 && !vm.envOr("ALLOW_ANY_CHAIN", false)) revert WrongChain(block.chainid);
        uint256 privateKey = vm.envUint("PRIVATE_KEY");
        address deployer = vm.addr(privateKey);
        address finalOwner = vm.envOr("OWNER", deployer);
        if (finalOwner == address(0)) revert InvalidOwner();
        vm.startBroadcast(privateKey);
        d.registry = new SponsorRegistry(deployer);
        d.vault = new SponsorVault(d.registry, deployer);
        d.quotaGuard = new QuotaGuard(d.registry, deployer);
        d.sessionManager = new SessionManager(d.registry, deployer);
        d.forwarder = new QMSForwarder(d.registry, d.vault, d.quotaGuard, d.sessionManager, deployer);
        d.counter = new GaslessCounter(address(d.forwarder));
        d.vault.setForwarder(address(d.forwarder));
        d.quotaGuard.setConsumer(address(d.forwarder));
        address[] memory protocolContracts = new address[](3);
        protocolContracts[0] = address(d.registry);
        protocolContracts[1] = address(d.vault);
        protocolContracts[2] = address(d.quotaGuard);
        d.sessionManager.setProtocolContracts(protocolContracts);
        d.sessionManager.setForwarder(address(d.forwarder));
        if (finalOwner != deployer) {
            d.registry.transferOwnership(finalOwner);
            d.vault.transferOwnership(finalOwner);
            d.quotaGuard.transferOwnership(finalOwner);
            d.sessionManager.transferOwnership(finalOwner);
            d.forwarder.transferOwnership(finalOwner);
        }
        vm.stopBroadcast();
        console2.log("SponsorRegistry", address(d.registry));
        console2.log("SponsorVault", address(d.vault));
        console2.log("QuotaGuard", address(d.quotaGuard));
        console2.log("SessionManager", address(d.sessionManager));
        console2.log("QMSForwarder", address(d.forwarder));
        console2.log("GaslessCounter", address(d.counter));
        console2.log("Current owner", deployer);
        console2.log("Requested owner (must accept if different)", finalOwner);
    }
}
