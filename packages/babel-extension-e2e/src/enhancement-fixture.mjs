import { createHash } from 'node:crypto';
import { parseWav, silentPcm16Wav } from './scenarios.mjs';

const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');
const fail = message => { throw Object.assign(new Error(message), { status: 400 }); };

function halveAmplitude(bytes, track) {
  const { format, data } = parseWav(bytes, message => fail(`Invalid enhancement fixture WAV: ${message}`));
  if (format.channels !== 1 || format.sampleRate !== track.sampleRate
    || !((format.encoding === 1 && format.bits === 16) || (format.encoding === 3 && format.bits === 32))
    || format.blockAlign !== format.bits / 8 || format.byteRate !== format.sampleRate * format.blockAlign
    || data.length !== track.frameCount * format.blockAlign) fail('Enhancement fixture source clock mismatch');
  const output = silentPcm16Wav(track.sampleRate, track.frameCount);
  for (let frame = 0; frame < track.frameCount; frame++) {
    const sample = format.encoding === 1 ? data.readInt16LE(frame * 2) / 32768 : data.readFloatLE(frame * 4);
    if (!Number.isFinite(sample)) fail('Nonfinite enhancement fixture PCM');
    output.writeInt16LE(Math.max(-32768, Math.min(32767, Math.round(sample * 16384))), 44 + frame * 2);
  }
  return output;
}

/** Speaker lanes per enhancement request: audio:1 … audio:N, N in 1..8. */
const MAX_TRACKS = 8;

/** Marked heavyweight inference boundary only; real multipart transport and byte verification. */
export async function enhancementFixtureResponse(payload, audioTracks) {
  if (!payload || typeof payload.taskId !== 'string' || !payload.taskId
    || typeof payload.model?.id !== 'string' || !/^[a-f0-9]{64}$/.test(payload.model?.sha256 ?? '')
    || !Array.isArray(payload.tracks) || payload.tracks.length < 1 || payload.tracks.length > MAX_TRACKS
    || new Set(payload.tracks.map(track => track.trackId)).size !== payload.tracks.length
    || audioTracks.length !== payload.tracks.length) fail('Invalid enhancement fixture request');
  const outputs = [];
  for (const [index, track] of payload.tracks.entries()) {
    if (track.fieldName !== `audio:${index + 1}` || typeof track.trackId !== 'string' || !track.trackId
      || typeof track.speakerKey !== 'string' || typeof track.trackLabel !== 'string'
      || !Number.isSafeInteger(track.sampleRate) || track.sampleRate <= 0 || track.sampleRate > 192000
      || !Number.isSafeInteger(track.frameCount) || track.frameCount <= 0
      || track.frameCount * 2 > 32 * 1024 * 1024) fail('Invalid enhancement fixture track');
    const source = audioTracks.find(source => source.fieldName === track.fieldName);
    if (!source) fail('Enhancement fixture lane is missing');
    const input = Buffer.from(await source.blob.arrayBuffer());
    if (sha256(input) !== track.sourceSha256) fail('Enhancement fixture source SHA-256 mismatch');
    const bytes = halveAmplitude(input, track);
    outputs.push({ bytes, metadata: {
      trackId: track.trackId, speakerKey: track.speakerKey, trackLabel: track.trackLabel,
      mimeType: 'audio/wav', sampleRate: track.sampleRate, frameCount: track.frameCount,
      sourceSha256: track.sourceSha256, wavSha256: sha256(bytes), totalBytes: bytes.length,
      chunkCount: Math.ceil(bytes.length / 524288),
    } });
  }
  const form = new FormData();
  form.append('result', JSON.stringify({ ok: true, provider: 'swarm', taskId: payload.taskId,
    model: payload.model.id, modelSha256: payload.model.sha256, tracks: outputs.map(output => output.metadata) }));
  for (const [index, output] of outputs.entries()) {
    form.append(`audio:${index + 1}`, new Blob([output.bytes], { type: 'audio/wav' }), `e2e-half-amplitude-${index + 1}.wav`);
  }
  const response = new Response(form);
  return { contentType: response.headers.get('content-type'), bytes: Buffer.from(await response.arrayBuffer()),
    tracks: outputs.map(output => output.metadata) };
}
