// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

/// @title AgentRegistry
/// @notice On-chain identity registry for open agentic websites.
/// @dev A site owner registers the URL of an agent network (for example
///      "https://pizza.example/little_oven_pizza") together with the SHA-256 hash of
///      its published .network.json file.
///
///      Records are keyed by (owner, network URL), not by URL alone, so nobody can
///      squat a URL: anyone may write a record, but a verifier only trusts the record of
///      the owner address that the site itself names in its public file
///      /.well-known/agent-owner.json. That proves control of the domain off-chain,
///      while the chain proves who signed and what configuration they committed to.
contract AgentRegistry {
    struct Agent {
        string networkUrl;     // Public URL of the agent network
        bytes32 networkHash;   // SHA-256 of the published .network.json bytes
        string metadataUri;    // Optional: link to a description, logo, docs
        uint64 registeredAt;   // Block timestamp of first registration
        uint64 updatedAt;      // Block timestamp of last change
        uint32 version;        // Increments on every hash update
        bool active;           // False once revoked
    }

    struct AgentKey {
        address owner;
        bytes32 urlKey;
    }

    /// owner => keccak256(networkUrl) => record
    mapping(address => mapping(bytes32 => Agent)) private _agents;

    /// Every (owner, url) ever registered, for enumeration by the hub site.
    AgentKey[] private _keys;

    event AgentRegistered(address indexed owner, bytes32 indexed urlKey, string networkUrl, bytes32 networkHash);
    event AgentUpdated(address indexed owner, bytes32 indexed urlKey, bytes32 networkHash, uint32 version);
    event AgentRevoked(address indexed owner, bytes32 indexed urlKey);
    event AgentReactivated(address indexed owner, bytes32 indexed urlKey, bytes32 networkHash);

    error EmptyUrl();
    error UrlTooLong();
    error EmptyHash();
    error AlreadyRegistered();
    error NotRegistered();
    error NotActive();
    error AlreadyActive();

    uint256 public constant MAX_URL_LENGTH = 512;

    /// @notice Register a new agent network under the caller's address.
    function register(string calldata networkUrl, bytes32 networkHash, string calldata metadataUri) external {
        bytes32 key = _checkedKey(networkUrl);
        if (networkHash == bytes32(0)) revert EmptyHash();
        Agent storage a = _agents[msg.sender][key];
        if (a.registeredAt != 0) revert AlreadyRegistered();

        uint64 nowTs = uint64(block.timestamp);
        a.networkUrl = networkUrl;
        a.networkHash = networkHash;
        a.metadataUri = metadataUri;
        a.registeredAt = nowTs;
        a.updatedAt = nowTs;
        a.version = 1;
        a.active = true;
        _keys.push(AgentKey(msg.sender, key));

        emit AgentRegistered(msg.sender, key, networkUrl, networkHash);
    }

    /// @notice Commit a new configuration hash after the site changes its agents.
    function updateHash(string calldata networkUrl, bytes32 newHash) external {
        if (newHash == bytes32(0)) revert EmptyHash();
        bytes32 key = keccak256(bytes(networkUrl));
        Agent storage a = _agents[msg.sender][key];
        if (a.registeredAt == 0) revert NotRegistered();
        if (!a.active) revert NotActive();

        a.networkHash = newHash;
        a.updatedAt = uint64(block.timestamp);
        a.version += 1;
        emit AgentUpdated(msg.sender, key, newHash, a.version);
    }

    /// @notice Change the optional metadata link.
    function updateMetadata(string calldata networkUrl, string calldata metadataUri) external {
        bytes32 key = keccak256(bytes(networkUrl));
        Agent storage a = _agents[msg.sender][key];
        if (a.registeredAt == 0) revert NotRegistered();
        a.metadataUri = metadataUri;
        a.updatedAt = uint64(block.timestamp);
    }

    /// @notice Mark an agent as no longer trusted (for example after a key leak).
    function revoke(string calldata networkUrl) external {
        bytes32 key = keccak256(bytes(networkUrl));
        Agent storage a = _agents[msg.sender][key];
        if (a.registeredAt == 0) revert NotRegistered();
        if (!a.active) revert NotActive();
        a.active = false;
        a.updatedAt = uint64(block.timestamp);
        emit AgentRevoked(msg.sender, key);
    }

    /// @notice Re-activate a revoked agent with a fresh configuration hash.
    function reactivate(string calldata networkUrl, bytes32 newHash) external {
        if (newHash == bytes32(0)) revert EmptyHash();
        bytes32 key = keccak256(bytes(networkUrl));
        Agent storage a = _agents[msg.sender][key];
        if (a.registeredAt == 0) revert NotRegistered();
        if (a.active) revert AlreadyActive();
        a.active = true;
        a.networkHash = newHash;
        a.updatedAt = uint64(block.timestamp);
        a.version += 1;
        emit AgentReactivated(msg.sender, key, newHash);
    }

    // ----------------------------------------------------------------- reads

    /// @notice Full record for (owner, networkUrl). registeredAt == 0 means none.
    function getAgent(address owner, string calldata networkUrl) external view returns (Agent memory) {
        return _agents[owner][keccak256(bytes(networkUrl))];
    }

    /// @notice One-call check used by verifier agents.
    /// @return registered A record exists for this owner and URL.
    /// @return active The record has not been revoked.
    /// @return hashMatches The given hash equals the committed hash.
    function verify(address owner, string calldata networkUrl, bytes32 liveHash)
        external
        view
        returns (bool registered, bool active, bool hashMatches)
    {
        Agent storage a = _agents[owner][keccak256(bytes(networkUrl))];
        registered = a.registeredAt != 0;
        active = a.active;
        hashMatches = registered && a.networkHash == liveHash;
    }

    function agentCount() external view returns (uint256) {
        return _keys.length;
    }

    /// @notice Page through every registration (owner plus record).
    function agentsPage(uint256 offset, uint256 limit)
        external
        view
        returns (address[] memory owners, Agent[] memory records)
    {
        uint256 total = _keys.length;
        if (offset >= total) return (new address[](0), new Agent[](0));
        uint256 end = offset + limit > total ? total : offset + limit;
        uint256 n = end - offset;
        owners = new address[](n);
        records = new Agent[](n);
        for (uint256 i = 0; i < n; i++) {
            AgentKey storage k = _keys[offset + i];
            owners[i] = k.owner;
            records[i] = _agents[k.owner][k.urlKey];
        }
    }

    function _checkedKey(string calldata networkUrl) private pure returns (bytes32) {
        uint256 len = bytes(networkUrl).length;
        if (len == 0) revert EmptyUrl();
        if (len > MAX_URL_LENGTH) revert UrlTooLong();
        return keccak256(bytes(networkUrl));
    }
}
