# One Holder for Each Contract Role

**Status:** design decision. No contract in this repository uses this design at this time.

## Purpose

This document describes a change to the access control of the Swarm storage incentive contracts.
The change makes sure that only one contract can have each permission at one time.

The change is not one deployment.
Each contract gets the change when that contract gets a new version for a different reason.
The section "Rollout" gives the rules.

## Terms

- **Version:** one deployment of a contract at one address. The contracts have no upgrade function, thus each change needs a new version at a new address.
- **Role:** a permission that a contract gives to an account. An account with the role can call a restricted function of that contract.
- **Holder:** an account that has a role.
- **Admin:** the account that has `DEFAULT_ADMIN_ROLE` on a contract. The admin grants and revokes the other roles of that contract.
- **Multisig:** a wallet contract that sends a transaction only after a set number of its owners sign it. The multisig is the admin of the mainnet contracts.
- **Batch of transactions:** a group of calls that the multisig sends in one transaction. All calls succeed, or all calls fail.
- **Paused:** the state in which a contract rejects the calls that change its data.
- **Switch:** the operation that stops the use of an old version and starts the use of a new version.
- **Node:** a computer that runs Bee, the software of the Swarm network, and stores data for the network.
- **BZZ:** the token of the Swarm network.
- **Postage batch:** an amount of storage that a user buys with BZZ in PostageStamp.
- **Stake:** the BZZ that a node locks in StakeRegistry to play the game.
- **Game:** the procedure in Redistribution that selects one node as the winner of each round. A round is 152 blocks.
- **Pot:** the BZZ in PostageStamp that the winner of a round receives.
- **Freeze** and **slash:** the two penalties for a node. A freeze stops the node from play for a time. A slash removes BZZ from its stake.
- **`AccessControl`:** the OpenZeppelin library contract that stores the roles in the contracts today.

## The Roles Today

The system has four contracts: PostageStamp, StakeRegistry, PriceOracle, and Redistribution.
Three of them give roles to other contracts of the system.

| Contract      | Role                 | Correct holder | Restricted functions            | Effect of the functions                  |
| ------------- | -------------------- | -------------- | ------------------------------- | ---------------------------------------- |
| PostageStamp  | `REDISTRIBUTOR_ROLE` | Redistribution | `withdraw`                      | Sends the pot to an address.             |
| PostageStamp  | `PRICE_ORACLE_ROLE`  | PriceOracle    | `setPrice`                      | Changes the storage price.               |
| StakeRegistry | `REDISTRIBUTOR_ROLE` | Redistribution | `freezeDeposit`, `slashDeposit` | Freezes a stake, or slashes it.          |
| PriceOracle   | `PRICE_UPDATER_ROLE` | Redistribution | `adjustPrice`                   | Starts a price adjustment for the round. |

Each of these four roles has exactly one correct holder.
The system does not need a second holder at a time.

## The Problem

`AccessControl` lets many accounts hold the same role.
This causes three problems for the four roles in the table.

1. **A switch needs two calls for each role.** The admin revokes the role from the old version and grants it to the new version. If the admin does not send the revoke, the old version keeps the role.
2. **Two versions can have the same permission at the same time.** If two Redistribution versions hold the roles and are not paused, each of them can send the pot, slash stakes, and change the price.
3. **The contract cannot list the holders of a role.** `AccessControl` has no such function. To find all holders, a person must read each `RoleGranted` event and each `RoleRevoked` event of the contract.

Today, only procedure prevents these problems: a checklist, a role check, and a batch of transactions for the switch.
The design below makes the contract prevent them.

## The Design

Each of the four roles becomes one stored address.
A function for the admin replaces the stored address.

### Rules

1. The contract stores one address for each permission. The address has a public getter.
2. Only the admin can call the setter.
3. The setter replaces the address. The old address loses the permission in the same call that gives it to the new address.
4. The restricted function compares `msg.sender` with the stored address. It does not call `hasRole`.
5. The constructor does not set the address. The address is the zero address until the admin sets it, thus a new version has no caller before the switch.
6. The admin can set the address to the zero address. Then no account can call the restricted functions.
7. The setter emits an event with the old address and the new address.
8. The new version does not contain the role constant. Thus no person can grant the old role in error.

### Names

Use these names in each new version.

| Contract      | Replaces             | Stored address  | Setter             | Event                  |
| ------------- | -------------------- | --------------- | ------------------ | ---------------------- |
| PostageStamp  | `REDISTRIBUTOR_ROLE` | `redistributor` | `setRedistributor` | `RedistributorChanged` |
| PostageStamp  | `PRICE_ORACLE_ROLE`  | `priceOracle`   | `setPriceOracle`   | `PriceOracleChanged`   |
| StakeRegistry | `REDISTRIBUTOR_ROLE` | `redistributor` | `setRedistributor` | `RedistributorChanged` |
| PriceOracle   | `PRICE_UPDATER_ROLE` | `priceUpdater`  | `setPriceUpdater`  | `PriceUpdaterChanged`  |

### Example

The example shows the change in StakeRegistry.
The other contracts use the same pattern with the names from the table.

```solidity
// Before
bytes32 public constant REDISTRIBUTOR_ROLE = keccak256("REDISTRIBUTOR_ROLE");

function freezeDeposit(address _owner, uint256 _time) external {
    if (!hasRole(REDISTRIBUTOR_ROLE, msg.sender)) revert OnlyRedistributor();
    // ...
}
```

```solidity
// After
address public redistributor;

event RedistributorChanged(address indexed previous, address indexed current);

function setRedistributor(address _redistributor) external {
    if (!hasRole(DEFAULT_ADMIN_ROLE, msg.sender)) revert Unauthorized();
    emit RedistributorChanged(redistributor, _redistributor);
    redistributor = _redistributor;
}

function freezeDeposit(address _owner, uint256 _time) external {
    if (msg.sender != redistributor) revert OnlyRedistributor();
    // ...
}
```

### What Stays the Same

- `DEFAULT_ADMIN_ROLE` stays in `AccessControl`. The multisig stays the admin.
- `PAUSER_ROLE` on PostageStamp stays a role. More than one account with this role causes no damage.
- The pause functions do not change.
- Redistribution does not change for this design. It gives no role to a different contract.
- The contracts that call the restricted functions do not change. A call from Redistribution to `withdraw` is the same call before and after.

## Results

- **No old permission stays after a switch.** One address has the permission, and the setter replaces it.
- **An old version cannot change the system.** An old Redistribution version cannot send the pot, freeze a stake, slash a stake, or change the price.
- **The check is one read.** A call to `redistributor()` returns the only account with the permission. No person must read the events.
- **The switch is shorter.** One setter call replaces one revoke call and one grant call.

## Limits

- **The pause of an old version stays mandatory.** Nodes can play the game on an old Redistribution version that is not paused. Those nodes get no BZZ, because the old version cannot send the pot.
- **The switch stays one batch of transactions.** If the admin sends the setter calls one at a time, PostageStamp and StakeRegistry refer to different Redistribution versions between the calls.
- **The design does not protect the admin key.** An admin that is not the multisig can set each address.

## Rollout

The contracts have no upgrade function.
PostageStamp holds all postage batches and the BZZ that pays for them.
StakeRegistry holds all stakes.
A new version of one of these contracts needs a migration of its data and its BZZ.
For this reason, the team does not deploy new versions only for this design.

**The rule: when a contract gets a new version for a different reason, that new version must include this design.**

| Contract       | Change in its next version                                                          |
| -------------- | ----------------------------------------------------------------------------------- |
| PostageStamp   | Replace `REDISTRIBUTOR_ROLE` and `PRICE_ORACLE_ROLE` with the two stored addresses. |
| StakeRegistry  | Replace `REDISTRIBUTOR_ROLE` with the stored address.                               |
| PriceOracle    | Replace `PRICE_UPDATER_ROLE` with the stored address.                               |
| Redistribution | No change.                                                                          |

### Mixed State

The contracts get the design at different times.
For a period, some contracts use roles and some contracts use stored addresses.
This is correct, because each contract controls its own access and the callers do not change.

In this period, the batch of transactions for a switch contains two types of calls:

- For a contract with roles: `revokeRole` for the old version and `grantRole` for the new version.
- For a contract with stored addresses: one call to the setter.

### Steps for the Pull Request of a New Version

Do these steps in the pull request that adds the new version of PostageStamp, StakeRegistry, or PriceOracle.

1. Add the stored address, the setter, and the event with the names from the table "Names".
2. Change each restricted function to compare `msg.sender` with the stored address.
3. Remove the role constant.
4. Add a test that an account that is not the admin cannot call the setter.
5. Add a test that the old address cannot call the restricted function after the setter call.
6. Add a test that no account can call the restricted function while the address is the zero address.
7. Change the deployment scripts that grant the role. They must call the setter.
8. Change the tools and the documents that read the role. They must read the stored address.
9. Publish the new contract interface for Bee, because the public functions of the contract change.
10. Change the status line of this document when the last contract has the design.
