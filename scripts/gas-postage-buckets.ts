// Gas of the stamp operations: master's PostageStamp (batch tree, PostageStampReference) against
// PostageStamp with bucket sums. Run: npx hardhat run scripts/gas-postage-buckets.ts
import { ethers, network } from 'hardhat';
import { BigNumber, Contract } from 'ethers';

const { keccak256, solidityPack } = ethers.utils;
const PRICE = 24000;
const BATCHES = 30;

async function mine(n: number) {
  if (n > 0) await network.provider.send('hardhat_mine', ['0x' + n.toString(16)]);
}

async function gas(tx: Promise<{ wait: () => Promise<{ gasUsed: BigNumber }> }>) {
  return (await (await tx).wait()).gasUsed.toNumber();
}

function median(xs: number[]) {
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.floor(s.length / 2)];
}

async function measure(name: string, token: Contract) {
  const [deployer] = await ethers.getSigners();
  const me = await deployer.getAddress();
  const c = await (await ethers.getContractFactory(name)).deploy(token.address, 16);
  await c.grantRole(await c.PRICE_ORACLE_ROLE(), me);
  await c.grantRole(await c.REDISTRIBUTOR_ROLE(), me);
  await token.approve(c.address, ethers.constants.MaxUint256);
  await c.setPrice(PRICE);
  const min: BigNumber = await c.minimumInitialBalancePerChunk();
  const r: Record<string, number> = {};

  // BATCHES batches with different balances: 1 to 4 times the minimum balance.
  const created: number[] = [];
  const ids: string[] = [];
  for (let i = 0; i < BATCHES; i++) {
    const nonce = keccak256(solidityPack(['string', 'uint256'], [name, i]));
    const perChunk = min.add(min.mul(i).div(10));
    created.push(await gas(c.createBatch(me, perChunk, 20, 16, nonce, false)));
    ids.push(keccak256(ethers.utils.defaultAbiCoder.encode(['address', 'bytes32'], [me, nonce])));
  }
  r['createBatch, median of 30'] = median(created);
  r['createBatch, first batch'] = created[0];

  r['topUp'] = await gas(c.topUp(ids[BATCHES - 1], min));
  r['increaseDepth'] = await gas(c.increaseDepth(ids[BATCHES - 2], 21));
  r['setPrice'] = await gas(c.setPrice(PRICE));
  await mine(100);
  r['withdraw, no batch expired'] = await gas(c.withdraw(me));

  // The first 10 batches expire (1.0 to 1.9 times the minimum balance).
  await mine(min.mul(2).div(PRICE).toNumber());
  r['expireLimited, 10 batches expired'] = await gas(c.expireLimited(ethers.constants.MaxUint256));
  // The next 10 batches expire. withdraw (Redistribution.claim calls it) does the expiry.
  await mine(min.div(PRICE).toNumber());
  r['withdraw, 10 batches expired'] = await gas(c.withdraw(me));
  r['createBatch, after the expiry'] = await gas(
    c.createBatch(me, min, 20, 16, keccak256(solidityPack(['string'], [name + 'late'])), false)
  );
  return r;
}

async function main() {
  const token = await (await ethers.getContractFactory('TestToken')).deploy('sBZZ', 'sBZZ', '1' + '0'.repeat(40));
  const master = await measure('PostageStampReference', token);
  const buckets = await measure('PostageStamp', token);
  console.log('| Operation | master (batch tree) | bucket sums | change |');
  console.log('| --- | ---: | ---: | ---: |');
  for (const k of Object.keys(master)) {
    const change = Math.round(((buckets[k] - master[k]) / master[k]) * 100);
    console.log(
      `| ${k} | ${master[k].toLocaleString('en-US')} | ${buckets[k].toLocaleString('en-US')} | ${
        change > 0 ? '+' : ''
      }${change}% |`
    );
  }
}

main()
  .then(() => process.exit(0))
  .catch((e) => {
    console.error(e);
    process.exit(1);
  });
