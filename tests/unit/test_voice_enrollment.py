import io
import wave

import pytest

from phainon_agent.voice.enrollment import prepare_reference_wav

np = pytest.importorskip('numpy')


def _write_wav(path, pcm, rate, *, channels=1, width=2):
    with wave.open(str(path), 'wb') as dest:
        dest.setparams((channels, width, rate, 0, 'NONE', 'not compressed'))
        dest.writeframes(pcm)


def _read_wav(content):
    with wave.open(io.BytesIO(content), 'rb') as source:
        return source.getparams(), np.frombuffer(source.readframes(source.getnframes()), dtype='<i2')


def test_stereo_pcm8_is_downmixed_to_mono_pcm16(tmp_path):
    path = tmp_path / 'reference.WAV'
    _write_wav(path, bytes((192, 128)) * 16_000, 16_000, channels=2, width=1)
    params, pcm = _read_wav(prepare_reference_wav(path))
    assert (params.nchannels, params.sampwidth, params.framerate, params.nframes) == (1, 2, 16_000, 16_000)
    assert np.all(pcm == 8_192)


def test_reference_below_16_khz_is_rejected(tmp_path):
    path = tmp_path / 'reference.wav'
    _write_wav(path, bytes((128,)) * 8_000, 8_000, width=1)
    with pytest.raises(ValueError, match='采样率须至少为 16 kHz'):
        prepare_reference_wav(path)


def test_pcm24_sign_and_scale_are_preserved(tmp_path):
    path = tmp_path / 'reference.wav'
    _write_wav(path, bytes.fromhex('000080 000040'), 16_000, width=3)
    _, pcm = _read_wav(prepare_reference_wav(path))
    assert pcm.tolist() == [-32_768, 16_384]


def test_long_reference_sliding_window_favors_sustained_audio(tmp_path):
    path = tmp_path / 'long.wav'
    rate = 16_000
    pcm = np.zeros(65 * rate, dtype='<i2')
    pcm[rate] = 32_767
    voiced = np.rint(4_000 * np.sin(2 * np.pi * 300 * np.arange(24 * rate) / rate))
    pcm[37 * rate:61 * rate] = voiced
    _write_wav(path, pcm.tobytes(), rate)

    result = prepare_reference_wav(path)
    params, clipped = _read_wav(result)
    assert 20 <= params.nframes / params.framerate <= 25
    assert len(result) <= 10_000_000
    assert np.mean(clipped.astype(np.float32) ** 2) > 6_000_000
    assert np.abs(clipped).max() <= 4_000


def test_oversized_reference_is_cropped_even_under_sixty_seconds(tmp_path):
    path = tmp_path / 'large.wav'
    rate = 48_000
    frame = np.array([[4_000, 4_000], [-4_000, -4_000]], dtype='<i2').tobytes()
    _write_wav(path, frame * (55 * rate // 2), rate, channels=2)
    assert path.stat().st_size > 10_000_000
    result = prepare_reference_wav(path)
    params, pcm = _read_wav(result)
    assert 20 <= params.nframes / params.framerate <= 25
    assert len(result) <= 10_000_000
    assert params.nchannels == 1
    assert set(pcm[:2]) == {-4_000, 4_000}


@pytest.mark.parametrize('extension', ['mp3', 'wav'])
def test_non_wav_reports_chinese_error(tmp_path, extension):
    path = tmp_path / f'reference.{extension}'
    path.write_bytes(b'not a waveform')
    with pytest.raises(ValueError, match='^请选择 WAV 格式参考音频$'):
        prepare_reference_wav(path)
