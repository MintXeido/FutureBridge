FutureBridge API 0.8.3

Key changes in 0.8.3
--------------------
- Portal Redesign (no item frames):
  - GET /v1/portals/targets?serverId=... returns all other enrolled non-suspended servers.
  - POST /v1/portals/activate takes { serverId, targetServerId, dimensionId, originX, originY, originZ, axis }
    (no patternKey). Stores canonical sorted pairKey in fb_portals.pattern_key.
  - Connection activates (active=1) when both servers have portals targeting each other;
    stays pending_pair (active=0, target_server_id preserved) while waiting for partner server.
  - Breaking/unregistering or retargeting either side recalculates the pair cleanly.
  - Migration key: portal-server-pair-v2.
