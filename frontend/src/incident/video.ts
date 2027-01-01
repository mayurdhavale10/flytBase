import { freshness, type Freshness } from '@cockpit/protocol';
import { bug } from './lab';
import { ApiError } from './api';

export interface VideoStatus {
  connected: boolean;
  /** When a new picture was last actually shown, or null if none yet. */
  lastFrameAt: number | null;
}

export const videoFreshness = (v: VideoStatus, viewerConnected: boolean, available: boolean, now: number): Freshness =>
  freshness({
    available,
    viewerConnected,
    sourceConnected: v.connected || v.lastFrameAt === null,
    sourceAt: v.lastFrameAt,
    receivedAt: v.lastFrameAt,
    now,
  });

const RETRY_MS = 1500;
const STALL_MS = 6000;

/** Leaves the last picture on screen (greyed out by the page) while there is no stream. */
function keepLastPicture(video: HTMLVideoElement): void {
  if (!video.srcObject || !video.videoWidth) return;
  const canvas = document.createElement('canvas');
  canvas.width = video.videoWidth;
  canvas.height = video.videoHeight;
  canvas.getContext('2d')!.drawImage(video, 0, 0);
  video.poster = canvas.toDataURL('image/jpeg', 0.7);
  video.srcObject = null;
}

/** Plays a drone's video and keeps reconnecting. Status is based on pictures shown, not on the connection alone. */
export function playVideo(
  video: HTMLVideoElement,
  negotiate: (offer: string) => Promise<string>,
  onStatus: (s: VideoStatus) => void,
): () => void {
  let pc: RTCPeerConnection | null = null;
  let stopped = false;
  let retry: ReturnType<typeof setTimeout> | undefined;
  let attemptAt = Date.now();
  let status: VideoStatus = { connected: false, lastFrameAt: null };
  const set = (p: Partial<VideoStatus>) => {
    status = { ...status, ...p };
    if (!stopped) onStatus(status);
  };

  const again = () => {
    if (stopped || retry) return;
    keepLastPicture(video);
    const old = pc;
    pc = null; // first, because closing paints one last black frame that must not count
    old?.close();
    if (!bug('frozen-live')) set({ connected: false });
    retry = setTimeout(() => {
      retry = undefined;
      void open();
    }, RETRY_MS);
  };

  const open = async () => {
    attemptAt = Date.now();
    const mine = new RTCPeerConnection();
    pc = mine;
    mine.addTransceiver('video', { direction: 'recvonly' });
    mine.ontrack = (e) => {
      video.srcObject = e.streams[0] ?? new MediaStream([e.track]);
      void video.play().catch(() => undefined);
    };
    mine.onconnectionstatechange = () => {
      if (pc === mine && ['failed', 'disconnected', 'closed'].includes(mine.connectionState)) again();
    };
    try {
      await mine.setLocalDescription(await mine.createOffer());
      await new Promise<void>((done) => {
        if (mine.iceGatheringState === 'complete') return done();
        mine.addEventListener('icegatheringstatechange', () => mine.iceGatheringState === 'complete' && done());
        setTimeout(done, 2000);
      });
      const answer = await negotiate(mine.localDescription!.sdp);
      if (stopped || pc !== mine) return mine.close();
      await mine.setRemoteDescription({ type: 'answer', sdp: answer });
    } catch (e) {
      if (!(e instanceof ApiError)) console.warn('[video]', e);
      if (pc === mine) again();
    }
  };

  // Count pictures actually shown. video.currentTime is no use here: it keeps running on a frozen WebRTC stream.
  const onFrame = () => {
    if (stopped) return;
    const now = Date.now();
    // Twice a second is enough for the label, and spares a phone 30 redraws a second.
    if (pc && (!status.connected || now - (status.lastFrameAt ?? 0) > 500)) set({ connected: true, lastFrameAt: now });
    video.requestVideoFrameCallback(onFrame);
  };
  video.requestVideoFrameCallback(onFrame);

  let lastTime = -1;
  const watch = setInterval(() => {
    if (bug('frozen-live') && status.lastFrameAt && pc && video.currentTime !== lastTime) {
      lastTime = video.currentTime;
      set({ connected: true, lastFrameAt: Date.now() });
    }
    if (pc && Date.now() - Math.max(attemptAt, status.lastFrameAt ?? 0) > STALL_MS) again();
  }, 500);
  void open();

  return () => {
    stopped = true;
    clearInterval(watch);
    clearTimeout(retry);
    pc?.close();
    video.srcObject = null;
    video.removeAttribute('poster');
  };
}
