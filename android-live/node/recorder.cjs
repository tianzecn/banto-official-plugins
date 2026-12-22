'use strict';

// Records a scrcpy stream into an MP4 file without re-encoding: H.264 video packets (Annex B, as
// scrcpy sends them) and, when phone audio is on, Opus audio packets. Muxing is done by
// mediabunny (vendor/mediabunny.cjs, unmodified, MPL-2.0; see THIRD-PARTY-LICENSES.txt).

const {
  Output,
  Mp4OutputFormat,
  FilePathTarget,
  EncodedVideoPacketSource,
  EncodedAudioPacketSource,
  EncodedPacket
} = require('./vendor/mediabunny.cjs');

const { t } = require('../i18n.js');

const OPUS_FRAME_SECONDS = 0.02; // scrcpy-server encodes 20 ms Opus frames

// avc1.PPCCLL from the first SPS of an Annex B buffer.
function avcCodecString(annexB) {
  for (let i = 0; i + 7 < annexB.length; i += 1) {
    if (annexB[i] === 0 && annexB[i + 1] === 0 && annexB[i + 2] === 1 && (annexB[i + 3] & 0x1f) === 7) {
      const hex = (b) => b.toString(16).padStart(2, '0');
      return `avc1.${hex(annexB[i + 4])}${hex(annexB[i + 5])}${hex(annexB[i + 6])}`;
    }
  }
  return 'avc1.640028';
}

class StreamRecorder {
  // videoSize: { width, height } of the stream; withAudio adds an Opus track.
  constructor(filePath, videoSize, withAudio) {
    this.filePath = filePath;
    this.videoSize = videoSize;
    this.output = new Output({
      format: new Mp4OutputFormat({ fastStart: false }),
      target: new FilePathTarget(filePath)
    });
    this.videoSource = new EncodedVideoPacketSource('avc');
    this.output.addVideoTrack(this.videoSource, { frameRate: 60 });
    this.audioSource = null;
    if (withAudio) {
      this.audioSource = new EncodedAudioPacketSource('opus');
      this.output.addAudioTrack(this.audioSource);
    }
    this.spsPps = null;
    this.opusHead = null;
    this.firstPts = null; // microseconds; the first recorded keyframe is time zero
    this.lastVideoTs = -1;
    this.lastAudioTs = -1;
    this.videoMetaSent = false;
    this.audioMetaSent = false;
    this.queue = Promise.resolve();
    this.error = null;
    this.stopped = false;
    this.startedAt = Date.now();
    this.keyframeWaiters = [];
  }

  // Resolves at the next recorded keyframe. scrcpy only sends frames when the picture changes,
  // so a keyframe requested at stop carries the last picture up to the moment recording ends.
  nextKeyframe() {
    return new Promise((resolve) => this.keyframeWaiters.push(resolve));
  }

  async start() {
    await this.output.start();
  }

  // Packets are added one after another; mediabunny wants them in order and resolves each add
  // when it is ready for more.
  enqueue(fn) {
    this.queue = this.queue.then(() => (this.error || this.stopped ? null : fn())).catch((err) => {
      this.error = this.error || err;
    });
  }

  video(isConfig, isKey, ptsUs, payload) {
    if (isConfig) {
      this.spsPps = Buffer.from(payload);
      return;
    }
    if (this.firstPts === null) {
      // The file starts at a keyframe, with SPS/PPS in front so the track configuration can be read.
      if (!isKey || !this.spsPps) return;
      this.firstPts = ptsUs;
    }
    const ts = (ptsUs - this.firstPts) / 1e6;
    if (ts <= this.lastVideoTs) return;
    this.lastVideoTs = ts;
    const data = isKey && this.spsPps ? Buffer.concat([this.spsPps, payload]) : payload;
    const packet = new EncodedPacket(new Uint8Array(data), isKey ? 'key' : 'delta', ts, 1 / 60);
    const meta = this.videoMetaSent ? undefined : {
      decoderConfig: {
        codec: avcCodecString(this.spsPps),
        codedWidth: this.videoSize.width,
        codedHeight: this.videoSize.height
      }
    };
    this.videoMetaSent = true;
    this.enqueue(() => this.videoSource.add(packet, meta));
    if (isKey && this.keyframeWaiters.length > 0) {
      for (const resolve of this.keyframeWaiters.splice(0)) resolve();
    }
  }

  audio(isConfig, ptsUs, payload) {
    if (!this.audioSource) return;
    if (isConfig) {
      this.opusHead = Buffer.from(payload);
      return;
    }
    // Audio starts with the video, so both tracks share time zero.
    if (this.firstPts === null || ptsUs < this.firstPts) return;
    const ts = (ptsUs - this.firstPts) / 1e6;
    if (ts <= this.lastAudioTs) return;
    this.lastAudioTs = ts;
    const packet = new EncodedPacket(new Uint8Array(payload), 'key', ts, OPUS_FRAME_SECONDS);
    const meta = this.audioMetaSent ? undefined : {
      decoderConfig: {
        codec: 'opus',
        sampleRate: 48000,
        numberOfChannels: 2,
        ...(this.opusHead ? { description: new Uint8Array(this.opusHead) } : {})
      }
    };
    this.audioMetaSent = true;
    this.enqueue(() => this.audioSource.add(packet, meta));
  }

  get seconds() {
    return Math.max(0, this.lastVideoTs);
  }

  // Finishes the file. Returns { file, seconds } or throws when nothing usable was recorded.
  async stop() {
    await this.queue;
    this.stopped = true;
    if (this.error) {
      await this.output.cancel().catch(() => {});
      throw this.error;
    }
    if (this.firstPts === null) {
      await this.output.cancel().catch(() => {});
      throw new Error(t('還沒有收到任何畫面，沒有錄到內容'));
    }
    await this.output.finalize();
    return { file: this.filePath, seconds: Math.round(this.seconds * 10) / 10 };
  }
}

module.exports = { StreamRecorder };
