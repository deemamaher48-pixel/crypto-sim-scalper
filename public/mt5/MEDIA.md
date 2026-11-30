# MT5 trade media

## Activation

1. Publish the application before using the new Telegram callbacks.
2. In Telegram → Media, request the relay update and confirm it. Existing safety checks refuse updates while bot positions or commands are unresolved.
3. Choose **Set up media**. This downloads the fixed sidecar asset and installs Pillow and imageio-ffmpeg binary wheels in the VPS Python environment. It does not restart MT5.
4. Request the EA update, confirm it when no bot position is open, and check the MetaEditor compile result. Native chart capture requires SimpleBridge v14.
5. Refresh Media. The panel reports the real sidecar heartbeat and capabilities. Test Gold/Silver snapshots before relying on automatic trade events.

## Behavior

- Only broker opening-history-owned bot deals are eligible. Mixed manual/bot netting positions are excluded from media attribution.
- Cloud ownership must also match an executed bot command. No media operation can place, close, resize or modify a trade.
- At most one entry, one partial exit and one final exit album per bot trade. Manual trades and stop-management updates do not produce albums.
- A single album combines chart, embedded receipt and a five-second MP4. Optional sound is embedded in the video, not sent as a separate voice notification.
- The entry replay shows recent broker closed bars. Subsequent replays use frames collected once a minute, up to the last 60 frames. This is a timelapse, not continuous desktop recording, and it cannot recover frames from before activation.
- Native MT5 capture uses a separate chart with trade-level display disabled. If unavailable, the image is explicitly labeled as a broker-candle render. FVG/Fibonacci drawings are visual candidates/guides, not assertions about the exact traded SMC zone; order-block geometry is not invented.
- Stale broker candles stop media generation. Chart generation/upload failure never blocks trading. Delivery failures appear in the Media panel.
- A sending reservation is written before Telegram delivery; ambiguous timeouts are not blindly resent. This favors no duplicates over guaranteed delivery in an ambiguous failure.
- Images ≤2 MiB; videos ≤15 MiB. Media processing uses one encoder thread and a separate lower-priority process. Job folders expire after 24 hours; open-ticket frame buffers are bounded.

## Verification status

Broker-candle render, H.264/AAC five-second encoding, owner Telegram multipart photo/video album delivery, duplicate upload suppression, authentication rejection and server panel read-back were tested in the sandbox. VPS MetaEditor compilation, native ChartScreenShot and automatic broker entry/partial/TP lifecycle remain deployment-time checks; they are not claimed verified by unit tests.