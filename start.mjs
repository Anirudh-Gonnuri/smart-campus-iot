// npm start: platform + virtual fleet. Use "npm run server" alone when real or Wokwi boards are connected.
await import("./platform/server.mjs");
(await import("./platform/fleet.mjs")).startFleet();
