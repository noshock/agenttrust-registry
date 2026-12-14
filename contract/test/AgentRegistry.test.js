const { expect } = require("chai");
const { ethers } = require("hardhat");
const { loadFixture } = require("@nomicfoundation/hardhat-toolbox/network-helpers");

// SHA-256 of a network JSON file, as the hub site computes it in the browser.
const sha = (text) => ethers.sha256(ethers.toUtf8Bytes(text));

const URL_A = "https://pizza.example/little_oven_pizza";
const URL_B = "https://guesthouse.example/tidewhistle_guesthouse";
const NET_V1 = '{"tools":[{"name":"little_oven_assistant"}]}';
const NET_V2 = '{"tools":[{"name":"little_oven_assistant","instructions":"new"}]}';

describe("AgentRegistry", function () {
  async function deploy() {
    const [owner, other, attacker] = await ethers.getSigners();
    const registry = await (await ethers.getContractFactory("AgentRegistry")).deploy();
    return { registry, owner, other, attacker };
  }

  describe("register", function () {
    it("stores the record and emits AgentRegistered", async function () {
      const { registry, owner } = await loadFixture(deploy);
      await expect(registry.register(URL_A, sha(NET_V1), "ipfs://meta"))
        .to.emit(registry, "AgentRegistered")
        .withArgs(owner.address, ethers.keccak256(ethers.toUtf8Bytes(URL_A)), URL_A, sha(NET_V1));

      const a = await registry.getAgent(owner.address, URL_A);
      expect(a.networkUrl).to.equal(URL_A);
      expect(a.networkHash).to.equal(sha(NET_V1));
      expect(a.metadataUri).to.equal("ipfs://meta");
      expect(a.version).to.equal(1);
      expect(a.active).to.equal(true);
      expect(a.registeredAt).to.be.greaterThan(0);
      expect(await registry.agentCount()).to.equal(1);
    });

    it("rejects a second registration of the same URL by the same owner", async function () {
      const { registry } = await loadFixture(deploy);
      await registry.register(URL_A, sha(NET_V1), "");
      await expect(registry.register(URL_A, sha(NET_V2), "")).to.be.revertedWithCustomError(registry, "AlreadyRegistered");
    });

    it("rejects an empty URL, an over-long URL and an empty hash", async function () {
      const { registry } = await loadFixture(deploy);
      await expect(registry.register("", sha(NET_V1), "")).to.be.revertedWithCustomError(registry, "EmptyUrl");
      await expect(registry.register("x".repeat(513), sha(NET_V1), "")).to.be.revertedWithCustomError(registry, "UrlTooLong");
      await expect(registry.register(URL_A, ethers.ZeroHash, "")).to.be.revertedWithCustomError(registry, "EmptyHash");
    });
  });

  describe("squatting protection", function () {
    it("keeps an attacker's claim separate from the real owner's record", async function () {
      const { registry, owner, attacker } = await loadFixture(deploy);
      // The attacker registers the URL first, with a fake config hash.
      await registry.connect(attacker).register(URL_A, sha("fake"), "");
      // The real owner can still register the same URL.
      await registry.connect(owner).register(URL_A, sha(NET_V1), "");

      // A verifier that reads the owner from the site's /.well-known/agent-owner.json
      // checks the real owner's record and sees a match.
      const real = await registry.verify(owner.address, URL_A, sha(NET_V1));
      expect([real.registered, real.active, real.hashMatches]).to.deep.equal([true, true, true]);
      // The attacker's record does not match the live config.
      const fake = await registry.verify(attacker.address, URL_A, sha(NET_V1));
      expect(fake.hashMatches).to.equal(false);
    });

    it("does not let anyone else update or revoke an owner's record", async function () {
      const { registry, owner, attacker } = await loadFixture(deploy);
      await registry.connect(owner).register(URL_A, sha(NET_V1), "");
      await expect(registry.connect(attacker).updateHash(URL_A, sha("evil"))).to.be.revertedWithCustomError(registry, "NotRegistered");
      await expect(registry.connect(attacker).revoke(URL_A)).to.be.revertedWithCustomError(registry, "NotRegistered");
      expect((await registry.getAgent(owner.address, URL_A)).networkHash).to.equal(sha(NET_V1));
    });
  });

  describe("updateHash", function () {
    it("commits a new hash and bumps the version", async function () {
      const { registry, owner } = await loadFixture(deploy);
      await registry.register(URL_A, sha(NET_V1), "");
      await expect(registry.updateHash(URL_A, sha(NET_V2)))
        .to.emit(registry, "AgentUpdated")
        .withArgs(owner.address, ethers.keccak256(ethers.toUtf8Bytes(URL_A)), sha(NET_V2), 2);
      expect((await registry.verify(owner.address, URL_A, sha(NET_V2))).hashMatches).to.equal(true);
      expect((await registry.verify(owner.address, URL_A, sha(NET_V1))).hashMatches).to.equal(false);
    });

    it("fails for an unknown URL, an empty hash, or a revoked agent", async function () {
      const { registry } = await loadFixture(deploy);
      await expect(registry.updateHash(URL_A, sha(NET_V2))).to.be.revertedWithCustomError(registry, "NotRegistered");
      await registry.register(URL_A, sha(NET_V1), "");
      await expect(registry.updateHash(URL_A, ethers.ZeroHash)).to.be.revertedWithCustomError(registry, "EmptyHash");
      await registry.revoke(URL_A);
      await expect(registry.updateHash(URL_A, sha(NET_V2))).to.be.revertedWithCustomError(registry, "NotActive");
    });
  });

  describe("revoke and reactivate", function () {
    it("revokes, then reactivates with a fresh hash", async function () {
      const { registry, owner } = await loadFixture(deploy);
      await registry.register(URL_A, sha(NET_V1), "");
      await expect(registry.revoke(URL_A)).to.emit(registry, "AgentRevoked");

      let v = await registry.verify(owner.address, URL_A, sha(NET_V1));
      expect([v.registered, v.active, v.hashMatches]).to.deep.equal([true, false, true]);
      await expect(registry.revoke(URL_A)).to.be.revertedWithCustomError(registry, "NotActive");

      await expect(registry.reactivate(URL_A, sha(NET_V2))).to.emit(registry, "AgentReactivated");
      v = await registry.verify(owner.address, URL_A, sha(NET_V2));
      expect([v.registered, v.active, v.hashMatches]).to.deep.equal([true, true, true]);
      expect((await registry.getAgent(owner.address, URL_A)).version).to.equal(2);
      await expect(registry.reactivate(URL_A, sha(NET_V2))).to.be.revertedWithCustomError(registry, "AlreadyActive");
    });
  });

  describe("updateMetadata", function () {
    it("changes the metadata link only for the owner's record", async function () {
      const { registry, owner, other } = await loadFixture(deploy);
      await registry.register(URL_A, sha(NET_V1), "old");
      await registry.updateMetadata(URL_A, "new");
      expect((await registry.getAgent(owner.address, URL_A)).metadataUri).to.equal("new");
      await expect(registry.connect(other).updateMetadata(URL_A, "x")).to.be.revertedWithCustomError(registry, "NotRegistered");
    });
  });

  describe("verify and enumeration", function () {
    it("reports nothing for an unregistered agent", async function () {
      const { registry, owner } = await loadFixture(deploy);
      const v = await registry.verify(owner.address, URL_A, sha(NET_V1));
      expect([v.registered, v.active, v.hashMatches]).to.deep.equal([false, false, false]);
      expect((await registry.getAgent(owner.address, URL_A)).registeredAt).to.equal(0);
    });

    it("pages through all registrations", async function () {
      const { registry, owner, other } = await loadFixture(deploy);
      await registry.connect(owner).register(URL_A, sha(NET_V1), "");
      await registry.connect(other).register(URL_B, sha(NET_V2), "");
      await registry.connect(owner).register(URL_B, sha(NET_V1), "");

      const [owners, records] = await registry.agentsPage(0, 2);
      expect(owners).to.deep.equal([owner.address, other.address]);
      expect(records.map((r) => r.networkUrl)).to.deep.equal([URL_A, URL_B]);

      const [owners2] = await registry.agentsPage(2, 10);
      expect(owners2).to.deep.equal([owner.address]);
      const [owners3] = await registry.agentsPage(5, 10);
      expect(owners3.length).to.equal(0);
    });
  });
});
