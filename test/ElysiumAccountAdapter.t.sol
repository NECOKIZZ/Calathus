// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {Test} from "forge-std/Test.sol";
import {ElysiumAccountReaderStub} from "../contracts/hypercore/ElysiumAccountReaderStub.sol";
import {IElysiumAccountReader} from "../contracts/interfaces/IElysiumAccountReader.sol";

contract ElysiumAccountAdapterTest is Test {
    function test_stub_is_not_live() public {
        IElysiumAccountReader stub = new ElysiumAccountReaderStub(99_801);
        assertFalse(stub.isLive());
        assertEq(ElysiumAccountReaderStub(address(stub)).elysiumChainId(), 99_801);
        IElysiumAccountReader mainnet = new ElysiumAccountReaderStub(99_901);
        assertFalse(mainnet.isLive());
    }

    function test_stub_reads_revert() public {
        ElysiumAccountReaderStub stub = new ElysiumAccountReaderStub(99_801);
        vm.expectRevert(ElysiumAccountReaderStub.ElysiumPrecompileNotLive.selector);
        stub.accountState(address(0xBEEF), 10_002, 1);
        vm.expectRevert(ElysiumAccountReaderStub.ElysiumPrecompileNotLive.selector);
        stub.coreUserExists(address(0xBEEF));
    }

    function test_stub_bad_chain_reverts() public {
        vm.expectRevert(abi.encodeWithSelector(ElysiumAccountReaderStub.BadChainId.selector, uint256(999)));
        new ElysiumAccountReaderStub(999); // HyperEVM mainnet is not Elysium
        vm.expectRevert(abi.encodeWithSelector(ElysiumAccountReaderStub.BadChainId.selector, uint256(1)));
        new ElysiumAccountReaderStub(1);
    }
}
