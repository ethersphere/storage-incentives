import { expect } from './util/chai';
import { deployments, ethers, network } from 'hardhat';
import { BigNumber, Contract, Signer } from 'ethers';

// PostageStamp keeps sums for each bucket of the normalised balance scale instead of a sorted tree of the
// batches. These tests check the bucket accounting. The last tests run random batch histories on
// PostageStamp and on master's PostageStamp (PostageStampReference) in the same blocks, and compare them:
// - the batch views of each live batch are equal after each step, and an expired batch has zero views;
// - validChunkCount is master's value plus the expired batches of the current bucket;
// - the bucket pot is never more than the reference pot, it is behind by less than one bucket for each chunk in
//   the current bucket, and it is equal when all batches are expired.

const { keccak256, solidityPack, defaultAbiCoder } = ethers.utils;
const ZERO = ethers.constants.HashZero;
const MAX = ethers.constants.MaxUint256;

async function mine(n: number) {
  if (n > 0) await network.provider.send('hardhat_mine', ['0x' + n.toString(16)]);
}

describe('PostageStamp bucket accounting', function () {
  let deployer: Signer, other: Signer;
  let me: string;
  let token: Contract, stamp: Contract;

  beforeEach(async function () {
    [deployer, , other] = await ethers.getSigners();
    me = await deployer.getAddress();
    token = await (await ethers.getContractFactory('TestToken')).deploy('sBZZ', 'sBZZ', '1' + '0'.repeat(30));
    stamp = await (await ethers.getContractFactory('PostageStamp')).deploy(token.address, 16);
    await stamp.grantRole(await stamp.PRICE_ORACLE_ROLE(), me);
    await stamp.grantRole(await stamp.REDISTRIBUTOR_ROLE(), me);
    await token.approve(stamp.address, MAX);
    await stamp.setPrice(24000);
  });

  async function create(nonce: string, perChunk: BigNumber | number, depth = 18) {
    await stamp.createBatch(me, perChunk, depth, 16, nonce, false);
    return keccak256(defaultAbiCoder.encode(['address', 'bytes32'], [me, nonce]));
  }

  it('keeps the events Bee follows', async function () {
    const perChunk = (await stamp.minimumInitialBalancePerChunk()).mul(2);
    await expect(stamp.createBatch(me, perChunk, 18, 16, ZERO, false)).to.emit(stamp, 'BatchCreated');
    const id = keccak256(defaultAbiCoder.encode(['address', 'bytes32'], [me, ZERO]));
    await expect(stamp.topUp(id, perChunk)).to.emit(stamp, 'BatchTopUp');
    await expect(stamp.increaseDepth(id, 19)).to.emit(stamp, 'BatchDepthIncrease');
    await expect(stamp.setPrice(1)).to.emit(stamp, 'PriceUpdate');
    await expect(stamp.withdraw(await other.getAddress())).to.emit(stamp, 'PotWithdrawn');
  });

  it('hides an expired batch at once and lets its id be used again', async function () {
    const perChunk = (await stamp.minimumInitialBalancePerChunk()).add(1000);
    const id = await create(ZERO, perChunk);
    expect((await stamp.batches(id)).owner).to.eq(me);

    await mine(perChunk.div(24000).toNumber() + 1);
    // No expiry call: the batch is expired by comparison with the outpayment.
    expect((await stamp.batches(id)).owner).to.eq(ethers.constants.AddressZero);
    expect(await stamp.batchOwner(id)).to.eq(ethers.constants.AddressZero);
    expect(await stamp.batchDepth(id)).to.eq(0);
    expect(await stamp.remainingBalance(id)).to.eq(0);
    await expect(stamp.topUp(id, 1000)).to.be.revertedWith('BatchExpired()');
    await expect(stamp.increaseDepth(id, 19)).to.be.revertedWith('BatchExpired()');

    // The id can be bought again. The old batch still pays its balance into the pot.
    await create(ZERO, perChunk, 17);
    expect(await stamp.batchDepth(id)).to.eq(17);
    await mine(2 * perChunk.div(24000).toNumber() + 200);
    await stamp.expireLimited(MAX);
    const size17 = BigNumber.from(1).shl(17);
    const size18 = BigNumber.from(1).shl(18);
    expect(await stamp.pot()).to.eq(perChunk.mul(size18.add(size17)));
  });

  it('accounts a batch that enters the current bucket', async function () {
    // With no minimum validity, a balance can be in the current bucket. The batch then pays its balance
    // from its purchase, when the bucket ends.
    await stamp.setMinimumValidityBlocks(0);
    await mine(30); // the outpayment moves into bucket 0, after its start
    const id = await create(ZERO, 24000 * 5, 18);
    const size = BigNumber.from(1).shl(18);
    expect(await stamp.liveSize()).to.eq(0);
    expect(await stamp.validChunkCount()).to.eq(size);

    // Top-up in the current bucket: the batch pays for the blocks that are over, and enters again.
    await mine(2);
    await stamp.topUp(id, 24000 * 3);
    const paidBefore = await stamp.pot();
    expect(paidBefore).to.eq(size.mul(24000 * 3)); // 3 blocks: 2 mined and the top-up block

    const bucket = (await stamp.BUCKET()).toNumber();
    await mine(Math.ceil(bucket / 24000) + 1);
    await stamp.expireLimited(MAX);
    expect(await stamp.pot()).to.eq(size.mul(24000 * 8));
    expect(await stamp.validChunkCount()).to.eq(0);
  });

  it('reports expired batches only when a bucket in use must close', async function () {
    const bucket = await stamp.BUCKET();
    expect(await stamp.expiredBatchesExist()).to.eq(false);
    const perChunk = await stamp.minimumInitialBalancePerChunk();
    await create(ZERO, perChunk);
    expect(await stamp.expiredBatchesExist()).to.eq(false);
    await mine(perChunk.div(24000).toNumber() - 10);
    expect(await stamp.expiredBatchesExist()).to.eq(false);
    await mine(Math.ceil(bucket.toNumber() / 24000) + 20);
    expect(await stamp.expiredBatchesExist()).to.eq(true);
    await stamp.expireLimited(25);
    expect(await stamp.expiredBatchesExist()).to.eq(false);
    expect(await stamp.pot()).to.eq(perChunk.shl(18));
  });

  it('pays the pot to the redistributor role and resets it', async function () {
    const perChunk = (await stamp.minimumInitialBalancePerChunk()).mul(2);
    await create(ZERO, perChunk);
    await mine(100);
    const to = await other.getAddress();
    await expect(stamp.connect(other).withdraw(to)).to.be.revertedWith('OnlyRedistributor()');
    const pot = await stamp.callStatic.totalPot();
    expect(pot).to.be.gt(0);
    await stamp.withdraw(to);
    // One more block of payment for the withdraw block.
    expect(await token.balanceOf(to)).to.eq(pot.add(BigNumber.from(24000).shl(18)));
    expect(await stamp.pot()).to.eq(0);
  });

  it('rejects a depth that does not fit the bucket sums', async function () {
    await stamp.setPrice(1);
    await stamp.setMinimumValidityBlocks(0);
    await expect(stamp.createBatch(me, 0, 65, 16, ZERO, false)).to.be.revertedWith('InvalidDepth()');
  });

  describe('matches master PostageStamp', function () {
    let expiredInCurrentBucketChecks = 0;
    // The local deploy fixture (deploy/local/010_deploy_cluster.ts) mines a block each 5 seconds. Such a block
    // can separate the two transactions of one step, or come between two reads. Stop it for these tests, and
    // start it again after them if the fixture ran.
    before(async function () {
      await network.provider.send('evm_setIntervalMining', [0]);
    });
    after(async function () {
      if (Object.keys(await deployments.all()).length > 0) {
        await network.provider.send('evm_setIntervalMining', [5000]);
      }
      // At least one history checks validChunkCount with expired batches in the current bucket.
      expect(expiredInCurrentBucketChecks).to.be.gt(0);
    });

    // Deterministic PRNG so a history can be replayed.
    function rng(seed: number) {
      let x = seed >>> 0 || 1;
      return (n: number) => {
        x ^= x << 13;
        x ^= x >>> 17;
        x ^= x << 5;
        return (x >>> 0) % n;
      };
    }

    // Seeds 1-3: the minimum balance is more than one bucket (as on mainnet). Seeds 4-5: no minimum, so
    // batches also enter the current bucket.
    for (const seed of [1, 2, 3, 4, 5]) {
      it(`random history ${seed}`, async function () {
        const minimumValidity = seed <= 3 ? 100 : 0;
        const reference = await (await ethers.getContractFactory('PostageStampReference')).deploy(token.address, 16);
        const buckets = await (await ethers.getContractFactory('PostageStamp')).deploy(token.address, 16);
        const BUCKET = await buckets.BUCKET();
        for (const c of [reference, buckets]) {
          await c.grantRole(await c.PRICE_ORACLE_ROLE(), me);
          await c.setMinimumValidityBlocks(minimumValidity);
          await token.approve(c.address, MAX);
        }

        // Every operation goes to both contracts in the same block.
        const both = async (fn: (c: Contract) => Promise<unknown>) => {
          await network.provider.send('evm_setAutomine', [false]);
          await fn(reference);
          await fn(buckets);
          await network.provider.send('evm_mine', []);
          await network.provider.send('evm_setAutomine', [true]);
        };
        const opts = { gasLimit: 10_000_000 };
        const pots = async () => {
          await both((c) => c.expireLimited(MAX, opts));
          const current = (await buckets.lastExpiryBalance()).div(BUCKET);
          return {
            reference: await reference.pot(),
            buckets: await buckets.pot(),
            live: await reference.validChunkCount(),
            currentBucketSize: (await buckets.buckets(current)).size,
          };
        };

        // The batch views of both contracts in the same block. A batch that is alive has the same views in
        // both. An expired batch has zero views in PostageStamp at once; master shows it until expireLimited
        // deletes it. After the expiry in master (swept), the views of all batches are equal.
        const AddressZero = ethers.constants.AddressZero;
        const seen = { alive: 0, hiddenBeforeExpiry: 0, expiredInCurrentBucket: 0 };
        const views = async (step: number, swept: boolean) => {
          const o = await buckets.currentTotalOutPayment();
          expect(o).to.eq(await reference.currentTotalOutPayment());
          for (const b of ids) {
            const [rb, bb] = await Promise.all([reference.batches(b.id), buckets.batches(b.id)]);
            const at = `step ${step} batch ${b.id.slice(0, 10)}`;
            if (rb.owner !== AddressZero && rb.normalisedBalance.gt(o)) {
              expect([...bb].map(String), at).to.deep.eq([...rb].map(String));
              expect(await buckets.remainingBalance(b.id), at).to.eq(await reference.remainingBalance(b.id));
              expect(await buckets.batchOwner(b.id), at).to.eq(await reference.batchOwner(b.id));
              expect(await buckets.batchDepth(b.id), at).to.eq(await reference.batchDepth(b.id));
              expect(await buckets.batchBucketDepth(b.id), at).to.eq(await reference.batchBucketDepth(b.id));
              seen.alive++;
            } else {
              if (rb.owner !== AddressZero) seen.hiddenBeforeExpiry++;
              expect([...bb].map(String), at).to.deep.eq([AddressZero, '0', '0', 'false', '0', '0']);
              expect(await buckets.remainingBalance(b.id), at).to.eq(0);
              if (swept) expect(rb.owner, at).to.eq(AddressZero);
            }
          }
        };

        const r = rng(seed * 7919);
        const ids: { id: string; depth: number; nb: BigNumber }[] = [];
        const newPrice = () => 22000 + r(20000);
        let price = newPrice();
        await both((c) => c.setPrice(price, opts));
        let checks = 0;
        let maxLag = BigNumber.from(0);
        const blocks = () => (minimumValidity > 0 ? 100 + r(1500) : 1 + r(400));

        for (let step = 0; step < 96; step++) {
          const op = r(10);
          if (op < 4 || ids.length === 0) {
            const nonce = keccak256(solidityPack(['uint256', 'uint256'], [seed, step]));
            const depth = 17 + r(3);
            const perChunk = price * blocks();
            await both((c) => c.createBatch(me, perChunk, depth, 16, nonce, false, opts));
            const id = keccak256(defaultAbiCoder.encode(['address', 'bytes32'], [me, nonce]));
            ids.push({ id, depth, nb: await buckets.batchNormalisedBalance(id) });
          } else if (op < 6) {
            const b = ids[r(ids.length)];
            if ((await buckets.remainingBalance(b.id)).gt(price)) {
              const amount = price * blocks();
              await both((c) => c.topUp(b.id, amount, opts));
              b.nb = await buckets.batchNormalisedBalance(b.id);
            }
          } else if (op < 7) {
            const b = ids[r(ids.length)];
            const rem = await buckets.remainingBalance(b.id);
            if (b.depth < 22 && rem.gt(price * (minimumValidity * 2 + 4))) {
              await both((c) => c.increaseDepth(b.id, b.depth + 1, opts));
              b.depth += 1;
              b.nb = await buckets.batchNormalisedBalance(b.id);
            }
          } else if (op < 8) {
            price = newPrice();
            await both((c) => c.setPrice(price, opts));
          } else {
            await mine(1 + r(minimumValidity > 0 ? 400 : 60));
          }
          await views(step, false);

          if (step % 8 === 7) {
            const p = await pots();
            await views(step, true);
            expect(await buckets.lastExpiryBalance()).to.eq(await reference.lastExpiryBalance());
            expect(await buckets.expiredBatchesExist()).to.eq(false);
            expect(await reference.expiredBatchesExist()).to.eq(false);
            // validChunkCount: master counts the live batches. PostageStamp also counts the expired batches
            // of the current bucket, until the bucket ends.
            // The outpayment at the expiry above.
            const o = await buckets.lastExpiryBalance();
            const current = o.div(BUCKET);
            let expiredInCurrent = BigNumber.from(0);
            for (const b of ids) {
              if (b.nb.lte(o) && b.nb.div(BUCKET).eq(current))
                expiredInCurrent = expiredInCurrent.add(BigNumber.from(2).pow(b.depth));
            }
            expect(await buckets.validChunkCount(), `step ${step}`).to.eq(p.live.add(expiredInCurrent));
            if (expiredInCurrent.gt(0)) seen.expiredInCurrentBucket++;
            // Never more than the reference, and behind by less than one bucket for each chunk in the
            // current bucket.
            expect(p.buckets.lte(p.reference), `step ${step}: buckets ${p.buckets} > reference ${p.reference}`).to.eq(
              true
            );
            const lag = p.reference.sub(p.buckets);
            expect(lag.lte(BUCKET.mul(p.currentBucketSize)), `step ${step}: lag ${lag}`).to.eq(true);
            if (lag.gt(maxLag)) maxLag = lag;
            checks++;
          }
        }
        expect(checks).to.eq(12);
        // The histories reach each case of the view checks.
        expect(seen.alive).to.be.gt(0);
        expect(seen.hiddenBeforeExpiry).to.be.gt(0);
        expiredInCurrentBucketChecks += seen.expiredInCurrentBucket;

        // Both contracts got the same payments, so the operations did the same on both.
        const paidIn = await token.balanceOf(buckets.address);
        expect(paidIn).to.eq(await token.balanceOf(reference.address));
        expect(paidIn.gt(0)).to.eq(true);

        // All batches expire. Then both contracts have the same pot, exactly.
        await mine(4000 + Math.ceil(BUCKET.toNumber() / 22000));
        const end = await pots();
        expect(end.live).to.eq(0);
        expect(end.buckets).to.eq(end.reference);
        // Not more than was paid in. A depth increase divides the remaining balance and drops the remainder.
        expect(end.buckets.lte(paidIn)).to.eq(true);
        expect(await buckets.liveSize()).to.eq(0);
        expect(await buckets.validChunkCount()).to.eq(0);
        expect(maxLag.gt(0)).to.eq(true);
      });
    }
  });
});
