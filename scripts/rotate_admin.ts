// Moves every AccessControl role that an old admin wallet holds to the deployer wallet,
// then revokes those roles from the old wallet.
//
// Old wallet key: OLD_ADMIN_SECRET env var (falls back to WALLET_SECRET2).
// New admin:      the deployer (WALLET_SECRET).
// Extra contracts (e.g. a previous Redistribution): EXTRA_REDISTRIBUTION=0x...,0x...
//
// Usage: npx hardhat run scripts/rotate_admin.ts --network testnet
// The script is idempotent: it skips grants and revokes that are already done.
import hre from 'hardhat';
import 'dotenv/config';
import { Contract } from 'ethers';

const CONTRACTS = ['TestToken', 'PostageStamp', 'PriceOracle', 'StakeRegistry', 'Redistribution'];

async function main() {
  const { deployments, getNamedAccounts, ethers, network } = hre;
  const { deployer } = await getNamedAccounts();
  const deployerSigner = await ethers.getSigner(deployer);

  const oldSecret = process.env.OLD_ADMIN_SECRET || process.env.WALLET_SECRET2;
  if (!oldSecret) throw new Error('set OLD_ADMIN_SECRET (or WALLET_SECRET2) in .env');
  const oldSigner = new ethers.Wallet(oldSecret, ethers.provider);
  const old = oldSigner.address;
  if (old.toLowerCase() === deployer.toLowerCase()) throw new Error('old admin is the deployer');
  const confirmations = network.name === 'hardhat' || network.name === 'localhost' ? 1 : 2;

  console.log(`network ${network.name}\nold admin ${old}\nnew admin ${deployer}\n`);

  const targets: { label: string; contract: Contract }[] = [];
  for (const name of CONTRACTS) {
    const d = await deployments.getOrNull(name);
    if (d) targets.push({ label: name, contract: new ethers.Contract(d.address, d.abi, ethers.provider) });
  }
  const redisAbi = (await deployments.get('Redistribution')).abi;
  for (const addr of (process.env.EXTRA_REDISTRIBUTION || '').split(',').filter(Boolean)) {
    targets.push({ label: `Redistribution@${addr}`, contract: new ethers.Contract(addr, redisAbi, ethers.provider) });
  }

  for (const { label, contract } of targets) {
    const roleNames: string[] = Object.values(contract.interface.functions)
      .filter((f) => /_ROLE$/.test(f.name) && f.inputs.length === 0)
      .map((f) => f.name)
      // Admin role last, so the old wallet can grant every other role first.
      .sort((a, b) => (a === 'DEFAULT_ADMIN_ROLE' ? 1 : b === 'DEFAULT_ADMIN_ROLE' ? -1 : 0));

    const held: { name: string; id: string }[] = [];
    for (const name of roleNames) {
      const id: string = await contract[name]();
      if (await contract.hasRole(id, old)) held.push({ name, id });
    }
    if (held.length === 0) {
      console.log(`${label} ${contract.address}: old admin holds no roles`);
      continue;
    }

    for (const { name, id } of held) {
      if (await contract.hasRole(id, deployer)) {
        console.log(`${label}: deployer already has ${name}`);
        continue;
      }
      const tx = await contract.connect(oldSigner).grantRole(id, deployer);
      await tx.wait(confirmations);
      console.log(`${label}: granted ${name} to deployer (${tx.hash})`);
    }
    for (const { name, id } of held) {
      const tx = await contract.connect(deployerSigner).revokeRole(id, old);
      await tx.wait(confirmations);
      console.log(`${label}: revoked ${name} from old admin (${tx.hash})`);
    }
  }

  console.log('\nfinal check');
  let ok = true;
  for (const { label, contract } of targets) {
    for (const f of Object.values(contract.interface.functions).filter(
      (f) => /_ROLE$/.test(f.name) && f.inputs.length === 0
    )) {
      const id = await contract[f.name]();
      const o = await contract.hasRole(id, old);
      if (o) ok = false;
      if (o || (await contract.hasRole(id, deployer))) {
        console.log(`  ${label} ${f.name}: old=${o} deployer=${await contract.hasRole(id, deployer)}`);
      }
    }
  }
  if (!ok) throw new Error('old admin still holds a role');
  console.log('old admin holds no roles');
}

main().catch((e) => {
  console.error(e.message || e);
  process.exit(1);
});
