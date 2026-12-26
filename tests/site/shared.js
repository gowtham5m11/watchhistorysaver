// Shared by the fake pages. Makes a silent, seekable media file so nothing is downloaded.
const params = new URLSearchParams(location.search);

function silentUrl(minutes) {
  const rate = 8000;
  const size = Math.max(1, Math.round(minutes * 60 * rate));
  const header = new DataView(new ArrayBuffer(44));
  const text = (at, s) => [...s].forEach((c, i) => header.setUint8(at + i, c.charCodeAt(0)));
  text(0, 'RIFF');
  header.setUint32(4, 36 + size, true);
  text(8, 'WAVEfmt ');
  header.setUint32(16, 16, true);
  header.setUint16(20, 1, true); // PCM
  header.setUint16(22, 1, true); // mono
  header.setUint32(24, rate, true);
  header.setUint32(28, rate, true);
  header.setUint16(32, 1, true);
  header.setUint16(34, 8, true); // bits
  text(36, 'data');
  header.setUint32(40, size, true);
  return URL.createObjectURL(new Blob([header, new Uint8Array(size).fill(128)], { type: 'audio/wav' }));
}

function loadVideo(video, minutes, autoplay) {
  if (video.src) URL.revokeObjectURL(video.src);
  video.src = silentUrl(minutes);
  if (autoplay) video.play().catch(() => {});
}

// Calls fn('near-end') once per source at 95%, and fn('ended')
function watchEnd(video, fn) {
  let near = false;
  video.addEventListener('loadstart', () => { near = false; });
  video.addEventListener('timeupdate', () => {
    if (near || !(video.currentTime / video.duration >= 0.95)) return;
    near = true;
    fn('near-end');
  });
  video.addEventListener('ended', () => fn('ended'));
}
