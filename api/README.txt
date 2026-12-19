FutureBridge API 0.8.4

Key changes in 0.8.4
--------------------
- Destination Portal Arrival Teleport (fb_portal_arrivals):
  - POST /v1/portals/arrival queues a 2-minute pending arrival pointing at the partner
    server's active portal (dimensionId, originX/Y/Z, axis).
  - POST /v1/portals/arrival/consume atomically reads and deletes the pending arrival
    on player join so the destination server teleports the player into its portal center.
  - Expired entries purged by runTempDataCleanup().
  - Migration key: portal-arrival-teleport-v1.
