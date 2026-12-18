# Hardhat Tasks

This directory contains custom Hardhat tasks for the Swarm project.

## Status Task

The `status` task provides a comprehensive overview of deployed contracts and their current state.

### Usage

```bash
# Check testnet contracts
npx hardhat status --target testnet

# Check mainnet contracts  
npx hardhat status --target mainnet
```

### What it checks

The status task performs the following checks for each deployed contract:

1. **Contract Status**: Whether the contract is paused or active
2. **Admin Roles**: Checks if the following addresses have admin roles:
   - Test Deployer: `0x265ea98Df7E5B4BE66584E352B069AD9F91d8966`
   - Main Deployer: `0x647942035bb69C8e4d7EB17C8313EBC50b0bABFA`
   - Multisig: `0xD5C070FEb5EA883063c183eDFF10BA6836cf9816`

3. **Role Assignments**: For contracts that should have specific roles:
   - **PostageStamp**: Checks `PRICE_ORACLE_ROLE` and `REDISTRIBUTOR_ROLE`
   - **Staking**: Checks `REDISTRIBUTOR_ROLE`

### Output Format

The task provides a clear visual output with:

- 🟢 **Green circle**: Active contracts
- 🔴 **Red circle**: Paused contracts  
- ✅ **Checkmark**: Correct role assignments
- ❌ **X mark**: Missing or incorrect role assignments
- ⚠️ **Warning**: Issues with role checking

### Example Output

```
🚀 Checking mainnet contract statuses...

📊 MAINNET CONTRACT STATUS SUMMARY
==================================================

🟢 postageStamp (0x45a1502382541Cd610CC9068e88727426b696293)
   Status: ACTIVE
   Admin Roles:
     ❌ Test Deployer: 0x265ea98Df7E5B4BE66584E352B069AD9F91d8966
     ✅ Main Deployer: 0x647942035bb69C8e4d7EB17C8313EBC50b0bABFA
     ✅ Multisig: 0xD5C070FEb5EA883063c183eDFF10BA6836cf9816
   Role Assignments:
     ✅ PRICE_ORACLE_ROLE:
       Expected: 0x45a1502382541Cd610CC9068e88727426b696293
       Actual: 0x45a1502382541Cd610CC9068e88727426b696293

📈 SUMMARY:
   Active Contracts: 5/5
   Admin Roles Assigned: 2
   Correct Role Assignments: 1/1
```

### Error Handling

The task includes robust error handling for:
- Contracts without pause functionality
- Contracts without role-based access control
- Network connectivity issues
- Missing deployment files

### Contracts Task

The `contracts` task displays contract deployment information for a specific network.

#### Usage

```bash
# Show mainnet contracts
npx hardhat contracts --target main

# Show testnet contracts
npx hardhat contracts --target test

# Show local contracts
npx hardhat contracts --target local

# Show pretestnet contracts
npx hardhat contracts --target pretestnet

# Show tenderly contracts
npx hardhat contracts --target tenderly
```

#### What it displays

- Contract addresses for the specified network
- Explorer URLs for each contract
- Formatted output for easy copying

---

### Deployments Task

The `deployments` task displays all deployed contracts in a copy-paste friendly format.

#### Usage

```bash
npx hardhat deployments
```

#### What it displays

- All deployed contracts for both mainnet and testnet
- Contract addresses with Etherscan explorer links
- Clean, copy-paste friendly format
- Automatically reads from `mainnet_deployed.json` and `testnet_deployed.json`

---

### Compare Task

The `compare` task compares bytecodes between two deployments to verify consistency.

#### Usage

```bash
# Compare mainnet vs testnet
npx hardhat compare --source mainnet --target testnet

# Compare testnet vs local
npx hardhat compare --source testnet --target local

# Compare mainnet vs tenderly
npx hardhat compare --source mainnet --target tenderly
```

#### What it does

- Compares bytecodes between deployments on different networks
- Shows which contracts are identical vs different
- Identifies missing contracts in either deployment
- Useful for verifying consistent deployments across networks
- Color-coded output: ✅ identical, ❌ different, ⚠️ missing

---

### Signatures Task

The `sigs` task generates ABI signatures for errors and functions.

#### Usage

```bash
# Generate signatures for PostageStamp contract
npx hardhat sigs --c PostageStamp

# Use custom Solidity file name
npx hardhat sigs --c PostageStamp --f MyFile
```

#### Parameters

- `--c`: Contract name (required)
- `--f`: Solidity file name (optional, defaults to contract name)

#### What it does

- Loads contract ABI from artifacts
- Generates error signatures with selectors
- Shows function selectors for debugging
- Useful for error handling and contract interaction

---

### Copy Task

The `copy` task uses the `copyBatch` function from the PostageStamp contract.

#### Usage

```bash
npx hardhat copy \
  --owner 0x1234... \
  --initialbalance 1000000000000000000 \
  --depth 20 \
  --bucketdepth 16 \
  --batchid 0xabcd... \
  --immutable false \
  --contract 0x5678...
```

#### Parameters

- `--owner`: The account's address
- `--initialbalance`: Initial balance for the batch
- `--depth`: Batch depth
- `--bucketdepth`: Bucket depth
- `--batchid`: Batch ID
- `--immutable`: Whether batch is immutable (true/false)
- `--contract`: PostageStamp contract address

#### What it does

- Estimates gas for the copyBatch transaction
- Adds 20% buffer to estimated gas
- Executes copyBatch with optimized gas settings

---

### Verify Deployments Task

The `verify-deployments` task publishes the source code of deployed contracts on the block explorer of the network. It uses the Etherscan API V2 and the Blockscout PRO API. Each API has one key for all chains. Mainnet (Gnosis Chain) uses Blockscout, because gnosisscan.io is a Blockscout explorer.

#### Usage

```bash
# Verify all testnet deployments
npx hardhat verify-deployments --network testnet

# Verify some mainnet deployments
npx hardhat verify-deployments --network mainnet --contracts Redistribution,PriceOracle
```

#### Parameters

- `--contracts`: Comma-separated deployment names. The default is all deployments in `deployments/<network>/`.

#### What it does

- Reads `ETHERSCAN_API_KEY` and `BLOCKSCOUT_API_KEY` from `.env`, and uses each explorer that has a key
- Reads the compiler input, compiler version, and constructor arguments from each deployment record
- Skips contracts that are already fully verified
- Sends the other contracts to the explorer and waits for the result
- Fails if a contract is not verified at the end

---

### Check Deployment Task

The `check-deployment` task checks the roles and the paused state of the contracts.
It uses the rules of the [Deployment Checklist](../docs/DEPLOYMENT_CHECKLIST.md).
If a check fails, the task exits with an error code.

#### Usage

```bash
# Normal state, and the state after the switch to a new version
npx hardhat check-deployment --network mainnet

# After the deployment of a new Redistribution, before the switch
npx hardhat check-deployment --network mainnet --stage before --old Redistribution=0x5069cdfB3D9E56d23B1cAeE83CE6109A7E4fd62d

# Read the events from a different RPC
npx hardhat check-deployment --network mainnet --logs-rpc https://rpc.gnosischain.com
```

#### Parameters

- `--stage`: `after` (default) or `before`. Use `after` for the normal state and after the switch. Use `before` after the deployment and before the switch.
- `--old`: the old versions, as `Name=address` pairs with commas between them. The names are `PostageStamp`, `StakeRegistry`, `PriceOracle` and `Redistribution`. This parameter is necessary with `--stage before`. With `--stage after`, it is necessary only for an old PostageStamp or StakeRegistry.
- `--logs-rpc`: the URL of an RPC for the events (see "Source of the events").

The task reads the current versions from `<network>_deployed.json`.
It reads the multisig address from `helper-hardhat-config.ts`.

#### How it finds the role holders

The contracts do not store a list of the holders of a role.
Thus the task reads each `RoleGranted` and `RoleRevoked` event of the contracts.
From these events, it calculates all holders of each role.
It confirms each holder with a `hasRole` call.

An account that got a role of a contract at some time is a version of that contract.
For example, each account that got `REDISTRIBUTOR_ROLE` is a Redistribution version.
Thus the task finds the old versions of Redistribution and PriceOracle without a list.
PostageStamp and StakeRegistry hold no role on other contracts, so the task cannot find their old versions.

#### What it checks

The task checks the three rules of the checklist, and prints one result for each rule in a summary.

- **Rule 1**: each contract has a maximum of one unpaused version.
- **Rule 2**: the multisig is the admin of each current version, and has `PAUSER_ROLE` on PostageStamp. No other account is an admin or a pauser of a version, current or old. Thus no deployer is an admin.
- **Rule 3**: each role in the role table of the checklist has the correct holder, and no other holder. Thus no old version holds a role on a current contract. With `--stage before`, the old version still holds the roles and the new version holds none.
- **Other checks**: the current versions are unpaused and the old versions are paused. With `--stage before`, the new version is paused. The multisig has contract code, so it is a Safe and not a single key. On mainnet, a single key is an error. On other networks, the task shows a warning. Redistribution, PriceOracle and StakeRegistry point to the current versions of the other contracts.

The task shows the roles that an account holds on an old version as information only.
These roles have no effect on the current contracts.

Example of the summary:

```
Summary
Rule 1  one unpaused version of each contract       PASS
Rule 2  only the multisig is an admin, no deployer   PASS
Rule 3  no old version has a role on a current one   FAIL (12)
Other   paused state, multisig, links                FAIL (2)
```

#### Source of the events

The task needs an RPC that gives the events from the full block range.
Many RPCs limit the block range or remove old events.
The task tries these sources in this sequence and prints the source that it uses:

1. The RPC of the network from `hardhat.config.ts`.
2. A public RPC: `https://rpc.gnosischain.com` for mainnet.
3. The Etherscan API, if `.env` contains `ETHERSCAN_API_KEY`. Testnet uses this source.

With `--logs-rpc`, the task uses only that RPC.
If the events do not show a grant that `hasRole` confirms, the event data is not complete and the task fails.

---

## Available Tasks Summary

- `status`: Check contract statuses and roles
- `contracts`: Display contract deployment information
- `deployments`: Show all deployed contracts in copy-paste friendly format
- `compare`: Compare bytecodes between deployments
- `signatures`: Generate ABI signatures for errors and functions
- `copy`: Use copyBatch function from PostageStamp contract 
- `verify-deployments`: Verify deployments on Etherscan (API V2) and Blockscout
- `check-deployment`: Check roles and paused state against the deployment checklist
