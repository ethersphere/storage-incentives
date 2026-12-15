import { expect } from './util/chai';
import { deployments, ethers, network } from 'hardhat';
import { BigNumber, Contract, Signer } from 'ethers';

// PostageStamp rounds the normalised balance of each batch down to the start of an expiry bucket. It keeps one chunk
// sum for each expiry bucket instead of a sorted tree of the batches. A winner gets what the batches paid up to the
// start of the current round. These tests check the rounding, the expiry and the pot. The last tests run random
// histories:
// - against master's PostageStamp (PostageStampReference) in the same blocks. The reference gets the rounded
//   amounts, so both have the same batches. Then the batch views, validChunkCount and all payments must be equal;
// - against a model in this file, which knows the payments of each batch. This also covers depth increases (master
//   does not round them) and the amount of each withdrawal.

const { keccak256, solidityPack, defaultAbiCoder, hexZeroPad } = ethers.utils;
const ZERO = ethers.constants.HashZero;
const AddressZero = ethers.constants.AddressZero;
const MAX = ethers.constants.MaxUint256;
const ROUND = 152;
const PRICE = 24000;

async function mine(n: number) {
  if (n > 0) await network.provider.send('hardhat_mine', ['0x' + n.toString(16)]);
}

async function blockNumber() {
  return Number(await network.provider.send('eth_blockNumber'));
}

// Mine until the next transaction is in block `offset` of a new round.
async function nextRound(offset: number) {
  const next = (await blockNumber()) + 1;
  await mine(ROUND - (next % ROUND) + offset);
}

function batchId(owner: string, nonce: string) {
  return keccak256(defaultAbiCoder.encode(['address', 'bytes32'], [owner, nonce]));
}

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

describe('PostageStamp expiry buckets', function () {
  let deployer: Signer, other: Signer;
  let me: string, winner: string;
  let token: Contract, stamp: Contract;
  let EXPIRY_BUCKET_WIDTH: BigNumber;

  // The local deploy fixture (deploy/local/010_deploy_cluster.ts) mines a block each 5 seconds. Such a block can come
  // between two steps of these tests. Stop it, and start it again after them if the fixture ran.
  before(async function () {
    await network.provider.send('evm_setIntervalMining', [0]);
  });
  after(async function () {
    if (Object.keys(await deployments.all()).length > 0) {
      await network.provider.send('evm_setIntervalMining', [5000]);
    }
  });

  async function deploy(name: string) {
    const c = await (await ethers.getContractFactory(name)).deploy(token.address, 16);
    await c.grantRole(await c.PRICE_ORACLE_ROLE(), me);
    await c.grantRole(await c.REDISTRIBUTOR_ROLE(), me);
    await token.approve(c.address, MAX);
    return c;
  }

  beforeEach(async function () {
    [deployer, , other] = await ethers.getSigners();
    me = await deployer.getAddress();
    winner = await other.getAddress();
    token = await (await ethers.getContractFactory('TestToken')).deploy('sBZZ', 'sBZZ', '1' + '0'.repeat(30));
    stamp = await deploy('PostageStamp');
    await stamp.setPrice(PRICE);
    EXPIRY_BUCKET_WIDTH = await stamp.EXPIRY_BUCKET_WIDTH();
  });

  async function create(nonce: string, perChunk: BigNumber | number, depth = 18) {
    await stamp.createBatch(me, perChunk, depth, 16, nonce, false);
    return batchId(me, nonce);
  }

  it('keeps the events Bee follows', async function () {
    const perChunk = (await stamp.minimumInitialBalancePerChunk()).mul(2);
    await expect(stamp.createBatch(me, perChunk, 18, 16, ZERO, false)).to.emit(stamp, 'BatchCreated');
    const id = batchId(me, ZERO);
    await expect(stamp.topUp(id, perChunk)).to.emit(stamp, 'BatchTopUp');
    await expect(stamp.increaseDepth(id, 19)).to.emit(stamp, 'BatchDepthIncrease');
    await expect(stamp.setPrice(1)).to.emit(stamp, 'PriceUpdate');
    await expect(stamp.withdraw(winner)).to.emit(stamp, 'PotWithdrawn');
  });

  it('rounds the end of a batch down to an expiry bucket, and charges only up to there', async function () {
    const perChunk = (await stamp.minimumInitialBalancePerChunk()).mul(3).add(12345);
    const roundDown = (v: BigNumber) => v.sub(v.mod(EXPIRY_BUCKET_WIDTH));

    let outPayment = (await stamp.currentTotalOutPayment()).add(PRICE);
    let end = roundDown(outPayment.add(perChunk));
    let charged = end.sub(outPayment).shl(18);
    await expect(stamp.createBatch(me, perChunk, 18, 16, ZERO, false))
      .to.emit(stamp, 'BatchCreated')
      .withArgs(batchId(me, ZERO), charged, end, me, 18, 16, false);
    expect(end.gt(outPayment.add(perChunk).sub(EXPIRY_BUCKET_WIDTH))).to.eq(true);
    expect(await token.balanceOf(stamp.address)).to.eq(charged);

    // A top-up of 2.5 expiry buckets adds 2 expiry buckets.
    const id = batchId(me, ZERO);
    end = end.add(EXPIRY_BUCKET_WIDTH.mul(2));
    await expect(stamp.topUp(id, EXPIRY_BUCKET_WIDTH.mul(5).div(2)))
      .to.emit(stamp, 'BatchTopUp')
      .withArgs(id, EXPIRY_BUCKET_WIDTH.mul(2).shl(18), end);
    charged = charged.add(EXPIRY_BUCKET_WIDTH.mul(2).shl(18));
    expect(await token.balanceOf(stamp.address)).to.eq(charged);

    // A depth increase also ends at the start of an expiry bucket.
    outPayment = (await stamp.currentTotalOutPayment()).add(PRICE);
    end = roundDown(outPayment.add(end.sub(outPayment).div(2)));
    await expect(stamp.increaseDepth(id, 19)).to.emit(stamp, 'BatchDepthIncrease').withArgs(id, 19, end);
    expect(await token.balanceOf(stamp.address)).to.eq(charged);
  });

  it('rejects a balance or a top-up that does not reach an expiry bucket', async function () {
    const perChunk = (await stamp.minimumInitialBalancePerChunk()).mul(2);
    const id = await create(ZERO, perChunk);
    await expect(stamp.topUp(id, EXPIRY_BUCKET_WIDTH.sub(1))).to.be.revertedWith('TopUpTooSmall()');
    await expect(stamp.topUp(id, 0)).to.be.revertedWith('TopUpTooSmall()');
    await stamp.topUp(id, EXPIRY_BUCKET_WIDTH);

    await stamp.setMinimumValidityBlocks(0);
    const nonce = hexZeroPad('0x01', 32);
    const toEdge = EXPIRY_BUCKET_WIDTH.sub((await stamp.currentTotalOutPayment()).add(PRICE).mod(EXPIRY_BUCKET_WIDTH));
    // One unit less than the distance to the next expiry bucket, in the next block and in the block after it.
    await expect(stamp.createBatch(me, toEdge.sub(1), 18, 16, nonce, false)).to.be.revertedWith('ZeroBalance()');
    await stamp.createBatch(me, toEdge.sub(PRICE), 18, 16, nonce, false);
  });

  it('hides an expired batch at once and lets its id be used again', async function () {
    const perChunk = (await stamp.minimumInitialBalancePerChunk()).add(EXPIRY_BUCKET_WIDTH);
    const id = await create(ZERO, perChunk);
    expect((await stamp.batches(id)).owner).to.eq(me);

    await mine(perChunk.div(PRICE).toNumber() + 1);
    // No expiry call: the batch is expired by comparison with the outpayment.
    expect((await stamp.batches(id)).owner).to.eq(AddressZero);
    expect(await stamp.batchOwner(id)).to.eq(AddressZero);
    expect(await stamp.batchDepth(id)).to.eq(0);
    expect(await stamp.remainingBalance(id)).to.eq(0);
    await expect(stamp.topUp(id, EXPIRY_BUCKET_WIDTH)).to.be.revertedWith('BatchExpired()');
    await expect(stamp.increaseDepth(id, 19)).to.be.revertedWith('BatchExpired()');

    // The id can be bought again. The old batch still pays its balance into the pot.
    await create(ZERO, perChunk, 17);
    expect(await stamp.batchDepth(id)).to.eq(17);
    expect(await stamp.validChunkCount()).to.eq(2 ** 17);
    await mine(perChunk.div(PRICE).toNumber() + 1);
    await stamp.expireLimited(MAX);
    expect(await stamp.validChunkCount()).to.eq(0);
    expect(await stamp.pot()).to.eq(await token.balanceOf(stamp.address));
  });

  it('expires a batch in the block in which the outpayment reaches its expiry bucket', async function () {
    const id = await create(ZERO, (await stamp.minimumInitialBalancePerChunk()).add(EXPIRY_BUCKET_WIDTH));
    const left = (await stamp.remainingBalance(id))
      .add(PRICE - 1)
      .div(PRICE)
      .toNumber();
    await mine(left - 1);
    expect(await stamp.batchOwner(id)).to.eq(me);
    expect(await stamp.expiredBatchesExist()).to.eq(false);

    await mine(1);
    expect(await stamp.batchOwner(id)).to.eq(AddressZero);
    expect(await stamp.expiredBatchesExist()).to.eq(true);
    await stamp.expireLimited(25);
    expect(await stamp.expiredBatchesExist()).to.eq(false);
    // The pot has the full price of the batch at once.
    expect(await stamp.pot()).to.eq(await token.balanceOf(stamp.address));
  });

  it('does not report an expiry bucket that a top-up emptied', async function () {
    const id = await create(ZERO, (await stamp.minimumInitialBalancePerChunk()).add(EXPIRY_BUCKET_WIDTH));
    const left = (await stamp.remainingBalance(id)).div(PRICE).toNumber();
    await stamp.topUp(id, EXPIRY_BUCKET_WIDTH.mul(10));
    await mine(left + 2); // after the first end of the batch
    expect(await stamp.batchOwner(id)).to.eq(me);
    expect(await stamp.expiredBatchesExist()).to.eq(false);
    expect(await stamp.validChunkCount()).to.eq(2 ** 18);
  });

  it('pays what the batches paid up to the start of the round', async function () {
    await expect(stamp.connect(other).withdraw(winner)).to.be.revertedWith('OnlyRedistributor()');
    await nextRound(0);
    await create(ZERO, (await stamp.minimumInitialBalancePerChunk()).mul(2)); // block 0 of a round
    const perBlock = BigNumber.from(PRICE).shl(18);

    // In the same round there is no completed round to pay for.
    await mine(99);
    await stamp.withdraw(winner); // block 100
    expect(await token.balanceOf(winner)).to.eq(0);
    expect(await stamp.pot()).to.eq(perBlock.mul(100));

    // In the next round the winner gets exactly one round. The blocks of the open round stay in the pot.
    await nextRound(90);
    expect(await stamp.callStatic.totalPot()).to.eq(perBlock.mul(ROUND));
    await stamp.withdraw(winner);
    expect(await token.balanceOf(winner)).to.eq(perBlock.mul(ROUND));
    expect(await stamp.pot()).to.eq(perBlock.mul(90));
    expect(await stamp.claimablePot()).to.eq(0);

    // A second withdrawal in the round pays nothing.
    await stamp.withdraw(winner);
    expect(await token.balanceOf(winner)).to.eq(perBlock.mul(ROUND));

    // The next winner gets the rounds after that, also if nobody claimed in one of them.
    await nextRound(80);
    await nextRound(80);
    await stamp.withdraw(winner);
    expect(await token.balanceOf(winner)).to.eq(perBlock.mul(3 * ROUND));
  });

  it('uses the old price up to the start of the round after a price change', async function () {
    await nextRound(0);
    await create(ZERO, (await stamp.minimumInitialBalancePerChunk()).mul(4)); // block 0 of a round
    await mine(ROUND + 49);
    // First update in the next round: the price change itself, in block 50.
    await stamp.setPrice(PRICE * 2);
    await mine(20);
    await stamp.withdraw(winner); // block 71
    expect(await token.balanceOf(winner)).to.eq(BigNumber.from(PRICE).shl(18).mul(ROUND));
    expect(await stamp.pot()).to.eq(
      BigNumber.from(PRICE)
        .shl(18)
        .mul(50 + 21 * 2)
    );
  });

  it('does the same when expireLimited needs many calls', async function () {
    await stamp.setMinimumValidityBlocks(0);
    for (let i = 1; i <= 6; i++)
      await create(hexZeroPad(ethers.utils.hexlify(i), 32), EXPIRY_BUCKET_WIDTH.mul(i + 1), 17);
    const paidIn = await token.balanceOf(stamp.address);
    await mine(1000);

    // Each call closes one expiry bucket. The open round is not closed yet, so the winner amount does not change.
    for (let i = 5; i >= 1; i--) {
      await stamp.expireLimited(1);
      expect(await stamp.validChunkCount()).to.eq(i * 2 ** 17);
      expect(await stamp.expiredBatchesExist()).to.eq(true);
      expect(await stamp.claimablePot()).to.eq(0);
    }
    await stamp.expireLimited(1);
    expect(await stamp.validChunkCount()).to.eq(0);
    expect(await stamp.expiredBatchesExist()).to.eq(false);
    expect(await stamp.pot()).to.eq(paidIn);
    await stamp.withdraw(winner);
    expect(await token.balanceOf(winner)).to.eq(paidIn);
  });

  it('rejects a depth that does not fit the chunk sums', async function () {
    await stamp.setMinimumValidityBlocks(0);
    await expect(stamp.createBatch(me, EXPIRY_BUCKET_WIDTH.mul(2), 65, 16, ZERO, false)).to.be.revertedWith(
      'InvalidDepth()'
    );
  });

  describe('matches master PostageStamp', function () {
    for (const seed of [1, 2, 3, 4, 5]) {
      it(`random history ${seed}`, async function () {
        // Seeds 1-3: there is a minimum validity, as on mainnet. Seeds 4-5: no minimum, so batches are shorter.
        const minimumValidity = seed <= 3 ? 100 : 0;
        const reference = await deploy('PostageStampReference');
        const tested = await deploy('PostageStamp');
        const opts = { gasLimit: 10_000_000 };

        // Every operation goes to both contracts in the same block.
        const both = async (fn: (c: Contract) => Promise<unknown>) => {
          await network.provider.send('evm_setAutomine', [false]);
          await fn(reference);
          await fn(tested);
          await network.provider.send('evm_mine', []);
          await network.provider.send('evm_setAutomine', [true]);
        };
        await both((c) => c.setMinimumValidityBlocks(minimumValidity, opts));

        const r = rng(seed * 7919);
        const ids: string[] = [];
        const newPrice = () => 22000 + r(20000);
        let price = newPrice();
        await both((c) => c.setPrice(price, opts));
        const blocks = () => 200 + r(minimumValidity > 0 ? 1500 : 300);
        const seen = { alive: 0, hiddenBeforeExpiry: 0, withdrawals: 0 };

        for (let step = 0; step < 96; step++) {
          const at = `step ${step}`;
          const op = r(10);
          const outPayment = (await tested.currentTotalOutPayment()).add(price); // in the next block
          if (op < 4 || ids.length === 0) {
            const nonce = keccak256(solidityPack(['uint256', 'uint256'], [seed, step]));
            const depth = 17 + r(5);
            const perChunk = BigNumber.from(price * blocks() + r(price));
            const rounded = perChunk.sub(outPayment.add(perChunk).mod(EXPIRY_BUCKET_WIDTH));
            await both((c) => c.createBatch(me, c === reference ? rounded : perChunk, depth, 16, nonce, false, opts));
            ids.push(batchId(me, nonce));
          } else if (op < 6) {
            const id = ids[r(ids.length)];
            if ((await tested.remainingBalance(id)).gt(price)) {
              const amount = BigNumber.from(price * blocks() + r(price));
              await both((c) =>
                c.topUp(id, c === reference ? amount.sub(amount.mod(EXPIRY_BUCKET_WIDTH)) : amount, opts)
              );
            }
          } else if (op < 7) {
            price = newPrice();
            await both((c) => c.setPrice(price, opts));
          } else if (op < 8) {
            await both((c) => c.withdraw(c.address === reference.address ? me : winner, opts));
            seen.withdrawals++;
          } else {
            await mine(1 + r(minimumValidity > 0 ? 400 : 100));
          }

          // A live batch has the same views in both. An expired batch has zero views in PostageStamp at once. Master
          // shows it until expireLimited deletes it.
          const now = await tested.currentTotalOutPayment();
          expect(now).to.eq(await reference.currentTotalOutPayment());
          for (const id of ids) {
            const [rb, bb] = await Promise.all([reference.batches(id), tested.batches(id)]);
            if (rb.owner !== AddressZero && rb.normalisedBalance.gt(now)) {
              expect([...bb].map(String), at).to.deep.eq([...rb].map(String));
              if (step % 8 === 7) {
                expect(await tested.remainingBalance(id), at).to.eq(await reference.remainingBalance(id));
                expect(await tested.batchOwner(id), at).to.eq(await reference.batchOwner(id));
                expect(await tested.batchDepth(id), at).to.eq(await reference.batchDepth(id));
                expect(await tested.batchBucketDepth(id), at).to.eq(await reference.batchBucketDepth(id));
              }
              seen.alive++;
            } else {
              if (rb.owner !== AddressZero) seen.hiddenBeforeExpiry++;
              expect([...bb].map(String), at).to.deep.eq([AddressZero, '0', '0', 'false', '0', '0']);
              expect(await tested.remainingBalance(id), at).to.eq(0);
            }
          }

          // The batches paid the same, and the same chunks are valid. Only the time of the payout differs: PostageStamp
          // holds exactly the tokens that its winners did not get yet.
          await both((c) => c.expireLimited(MAX, opts));
          expect(await tested.validChunkCount(), at).to.eq(await reference.validChunkCount());
          expect(await tested.lastExpiryBalance(), at).to.eq(await reference.lastExpiryBalance());
          expect(await tested.expiredBatchesExist(), at).to.eq(false);
          const potDifference = (await tested.pot()).sub(await reference.pot());
          const tokenDifference = (await token.balanceOf(tested.address)).sub(await token.balanceOf(reference.address));
          expect(potDifference, at).to.eq(tokenDifference);
        }
        expect(seen.alive).to.be.gt(0);
        expect(seen.hiddenBeforeExpiry).to.be.gt(0);
        expect(seen.withdrawals).to.be.gt(0);

        // All batches expire. Then both pots have all that is left.
        await mine(8000);
        await both((c) => c.expireLimited(MAX, opts));
        for (const c of [reference, tested]) {
          expect(await c.validChunkCount()).to.eq(0);
          expect(await c.pot()).to.eq(await token.balanceOf(c.address));
          expect((await c.pot()).gt(0)).to.eq(true);
        }
      });
    }
  });

  describe('matches a model of the payments', function () {
    for (const seed of [1, 2, 3, 4, 5, 6]) {
      it(`random history ${seed}`, async function () {
        const r = rng(seed * 104729);
        const b0 = BigNumber.from(0);
        const roundDown = (v: BigNumber) => v.sub(v.mod(EXPIRY_BUCKET_WIDTH));
        await stamp.setMinimumValidityBlocks(1);

        // The outpayment at each price change, to compute the outpayment at any later block.
        const prices: { block: number; outPayment: BigNumber; price: number }[] = [];
        const outPaymentAt = (block: number) => {
          const p = [...prices].reverse().find((x) => x.block <= block);
          return p ? p.outPayment.add(BigNumber.from(p.price).mul(block - p.block)) : b0;
        };
        const setPrice = async (price: number) => {
          const next = (await blockNumber()) + 1;
          const outPayment = prices.length ? outPaymentAt(next) : (await stamp.currentTotalOutPayment()).add(PRICE);
          await stamp.setPrice(price);
          prices.push({ block: next, outPayment, price });
        };
        // `chunks` chunks pay from outpayment `from` to outpayment `to`.
        const payments: { from: BigNumber; to: BigNumber; chunks: BigNumber }[] = [];
        const paidUpTo = (o: BigNumber) =>
          payments.reduce((sum, p) => {
            const to = p.to.lt(o) ? p.to : o;
            return to.gt(p.from) ? sum.add(to.sub(p.from).mul(p.chunks)) : sum;
          }, b0);
        const batches: { id: string; depth: number; last: (typeof payments)[0] }[] = [];

        await setPrice(22000 + r(380000));
        let charged = b0;
        const seen = { withdrawals: 0, depthIncreases: 0, expired: 0, inTheRound: 0 };

        for (let step = 0; step < 250; step++) {
          const at = `step ${step}`;
          const block = (await blockNumber()) + 1;
          const o = outPaymentAt(block);
          const live = batches.filter((b) => b.last.to.gt(o));
          const pick = live[r(Math.max(live.length, 1))];
          const op = r(100);
          if (op < 40) {
            const nonce = hexZeroPad(ethers.utils.hexlify(step + 1), 32);
            const depth = 17 + r(6);
            const amount = EXPIRY_BUCKET_WIDTH.add(r(60_000_000));
            await stamp.createBatch(me, amount, depth, 16, nonce, false);
            const last = { from: o, to: roundDown(o.add(amount)), chunks: BigNumber.from(2 ** depth) };
            payments.push(last);
            batches.push({ id: batchId(me, nonce), depth, last });
            charged = charged.add(last.to.sub(o).mul(last.chunks));
          } else if (op < 52 && pick) {
            const amount = EXPIRY_BUCKET_WIDTH.add(r(20_000_000));
            await stamp.topUp(pick.id, amount);
            pick.last.to = pick.last.to.add(roundDown(amount));
            charged = charged.add(roundDown(amount).mul(pick.last.chunks));
          } else if (op < 62 && pick) {
            const end = roundDown(o.add(pick.last.to.sub(o).div(2)));
            if (end.gt(o)) {
              await stamp.increaseDepth(pick.id, ++pick.depth);
              pick.last.to = o;
              pick.last = { from: o, to: end, chunks: BigNumber.from(2 ** pick.depth) };
              payments.push(pick.last);
              seen.depthIncreases++;
            }
          } else if (op < 70) {
            await setPrice(22000 + r(380000));
          } else if (op < 85) {
            await mine(1 + r(r(6) ? 40 : 400));
          } else {
            const before = await token.balanceOf(winner);
            await stamp.withdraw(winner);
            const after = await token.balanceOf(winner);
            // All winners together have exactly what the batches paid up to the start of this round.
            const start = outPaymentAt(block - (block % ROUND));
            expect(after, at).to.eq(paidUpTo(start));
            if (after.gt(before)) seen.withdrawals++;
            // The pot has the payments of the open round.
            expect(await stamp.pot(), at).to.eq(paidUpTo(o).sub(after));
            expect(await token.balanceOf(stamp.address), at).to.eq(charged.sub(after));
            const alive = batches.filter((b) => b.last.to.gt(o));
            expect(await stamp.validChunkCount(), at).to.eq(alive.reduce((sum, b) => sum.add(b.last.chunks), b0));
            seen.expired = batches.length - alive.length;
            if (batches.some((b) => b.last.to.gt(start) && b.last.to.lte(o))) seen.inTheRound++;
          }
          if (pick) {
            const { normalisedBalance, depth } = await stamp.batches(pick.id);
            if (depth !== 0) expect(normalisedBalance, at).to.eq(pick.last.to);
          }
        }
        // The history reaches each case.
        expect(seen.withdrawals).to.be.gt(5);
        expect(seen.depthIncreases).to.be.gt(0);
        expect(seen.expired).to.be.gt(0);
        expect(seen.inTheRound).to.be.gt(0);
      });
    }
  });
});
