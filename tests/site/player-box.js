// Puts the player into #player, in the page or in a frame on another origin.
// player=cross needs a second server on the next port up.
function createPlayer(onState) {
  const minutes = Number(params.get('minutes')) || 10;
  const box = document.getElementById('player');

  if (params.get('player') === 'cross') {
    const host = location.hostname === 'localhost' ? '127.0.0.1' : 'localhost';
    const frame = document.createElement('iframe');
    frame.id = 'frame';
    frame.allow = 'autoplay; fullscreen';
    const folder = location.pathname.replace(/[^/]*$/, '');
    frame.src = `http://${host}:${Number(location.port || 80) + 1}${folder}player.html?minutes=${minutes}`;
    box.append(frame);
    addEventListener('message', (e) => {
      if (e.source === frame.contentWindow && e.data?.player) onState(e.data.player);
    });
    return { reload: () => frame.contentWindow.postMessage({ load: minutes }, '*') };
  }

  const video = document.createElement('video');
  video.id = 'video';
  video.controls = true;
  box.append(video);
  loadVideo(video, minutes, false);
  watchEnd(video, onState);
  return { reload: () => loadVideo(video, minutes, true) };
}
