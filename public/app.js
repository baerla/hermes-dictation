const form = document.querySelector('#dictation-form');
const recordButton = document.querySelector('#record-button');
const submitButton = document.querySelector('#submit-button');
const prompt = document.querySelector('#prompt');
const playback = document.querySelector('#audio-playback');
const recordingStatus = document.querySelector('#recording-status');
const status = document.querySelector('#status');

let recorder;
let stream;
let chunks = [];
let audioBlob = null;
let playbackUrl = null;
let recording = false;

function setStatus(message, error = false) {
  status.textContent = message;
  status.classList.toggle('error', error);
}

function supportedMimeType() {
  const candidates = [
    'audio/webm;codecs=opus',
    'audio/webm',
    'audio/mp4',
    'audio/ogg;codecs=opus',
  ];
  return candidates.find((type) => MediaRecorder.isTypeSupported(type)) || '';
}

async function startRecording() {
  if (!navigator.mediaDevices?.getUserMedia || !window.MediaRecorder) {
    setStatus('This browser does not support audio recording. Use a current Chrome, Edge, Firefox, or Safari browser.', true);
    return;
  }

  try {
    stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    const mimeType = supportedMimeType();
    recorder = new MediaRecorder(stream, mimeType ? { mimeType } : undefined);
    chunks = [];
    audioBlob = null;
    prompt.value = '';
    submitButton.disabled = true;
    playback.hidden = true;
    if (playbackUrl) URL.revokeObjectURL(playbackUrl);

    recorder.addEventListener('dataavailable', (event) => {
      if (event.data.size > 0) chunks.push(event.data);
    });
    recorder.addEventListener('stop', () => {
      const type = recorder.mimeType || mimeType || 'audio/webm';
      audioBlob = new Blob(chunks, { type });
      playbackUrl = URL.createObjectURL(audioBlob);
      playback.src = playbackUrl;
      playback.hidden = false;
      stream.getTracks().forEach((track) => track.stop());
      recordButton.textContent = 'Record again';
      recordingStatus.textContent = 'Recording ready';
      submitButton.disabled = false;
      setStatus('Recording ready. Submit it to transcribe and send.');
    });
    recorder.start();
    recording = true;
    recordButton.textContent = 'Stop recording';
    recordingStatus.textContent = 'Recording…';
    setStatus('Recording in progress.');
  } catch (error) {
    setStatus(`Could not access the microphone: ${error.message}`, true);
    stream?.getTracks().forEach((track) => track.stop());
  }
}

function stopRecording() {
  if (recorder && recorder.state !== 'inactive') recorder.stop();
  recording = false;
  recordButton.textContent = 'Recording ready';
  recordingStatus.textContent = 'Finishing recording…';
}

recordButton.addEventListener('click', () => {
  if (recording) stopRecording();
  else startRecording();
});

form.addEventListener('submit', async (event) => {
  event.preventDefault();
  if (!audioBlob || recording) return;

  submitButton.disabled = true;
  recordButton.disabled = true;
  setStatus('Transcribing and sending to Hermes…');

  try {
    const response = await fetch('/api/transcribe', {
      method: 'POST',
      headers: { 'Content-Type': audioBlob.type || 'audio/webm' },
      body: audioBlob,
    });
    const result = await response.json();
    if (result.transcript) prompt.value = result.transcript;
    if (!response.ok || !result.ok) {
      throw new Error(result.error || `Request failed with status ${response.status}`);
    }
    setStatus('Transcript sent to Hermes.');
  } catch (error) {
    setStatus(error.message, true);
  } finally {
    recordButton.disabled = false;
    submitButton.disabled = !audioBlob;
  }
});

window.addEventListener('beforeunload', () => {
  stream?.getTracks().forEach((track) => track.stop());
  if (playbackUrl) URL.revokeObjectURL(playbackUrl);
});
