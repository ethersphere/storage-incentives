import { expect } from './util/chai';
import { ethers } from 'hardhat';
import { hexlify } from 'ethers/lib/utils';
import { randomBytes } from 'crypto';

describe('Signatures', () => {
  let harness: Awaited<ReturnType<typeof deployHarness>>;

  async function deployHarness() {
    const factory = await ethers.getContractFactory('SignaturesHarness');
    return factory.deploy();
  }

  before(async () => {
    harness = await deployHarness();
  });

  it('rejects SOC verification bypass via address(0) and malformed signature', async () => {
    const identifier = randomBytes(32);
    const chunkAddr = randomBytes(32);
    const malformedSignature = '0x' + '00'.repeat(65);

    const verified = await harness.socVerify(
      ethers.constants.AddressZero,
      malformedSignature,
      hexlify(identifier),
      hexlify(chunkAddr)
    );

    expect(verified).to.be.false;
  });

  it('reverts SOC verification with invalid signature length', async () => {
    const identifier = randomBytes(32);
    const chunkAddr = randomBytes(32);
    const shortSignature = '0x' + '00'.repeat(64);

    await expect(
      harness.socVerify(ethers.Wallet.createRandom().address, shortSignature, hexlify(identifier), hexlify(chunkAddr))
    ).to.be.revertedWith('InvalidSignatureLength()');
  });

  // No high-s test here. The contract accepts a high-s signature on a real chain,
  // because the ecrecover precompile accepts it, and the bee client accepts it too.
  // The ecrecover precompile of Hardhat 2.22.1 returns empty data for high-s,
  // so a local test cannot show the real behaviour.

  it('accepts a valid SOC signature', async () => {
    const wallet = ethers.Wallet.createRandom();
    const identifier = randomBytes(32);
    const chunkAddr = randomBytes(32);
    const messageHash = ethers.utils.solidityKeccak256(['bytes32', 'bytes32'], [identifier, chunkAddr]);
    const signature = await wallet.signMessage(ethers.utils.arrayify(messageHash));

    const verified = await harness.socVerify(wallet.address, signature, hexlify(identifier), hexlify(chunkAddr));

    expect(verified).to.be.true;
  });
});
