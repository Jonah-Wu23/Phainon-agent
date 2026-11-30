import wave
from array import array
from io import BytesIO

import pytest
from pydantic import ValidationError

from phainon_agent.backend.desktop_preferences import DesktopPreferenceStore
from phainon_agent.storage.sqlite import SQLiteStore
from phainon_agent.voice.contracts import INPUT_RATE, OUTPUT_RATE
from phainon_agent.voice.local_providers import _speaker_pcm, pcm_wav


def test_local_voice_preferences_round_trip(tmp_path):
    db = tmp_path / 'preferences.db'
    store = SQLiteStore(db)
    preferences = DesktopPreferenceStore(store)
    assert preferences.read().voice_provider == 'dashscope'
    reference = str(tmp_path / 'reference.wav')
    preferences.save({'voice_provider': 'local', 'sensevoice_url': 'http://127.0.0.1:50000/',
                      'voice_reference_audio': reference, 'voice_reference_text': '午后好。'})
    store.close()

    store = SQLiteStore(db)
    try:
        preferences = DesktopPreferenceStore(store)
        public = preferences.read().public()
        assert public['voice_provider'] == 'local'
        assert public['sensevoice_url'] == 'http://127.0.0.1:50000'
        assert public['voice_reference_audio'] == reference
        assert public['voice_reference_text'] == '午后好。'
        with pytest.raises(ValidationError, match='参考音频路径'):
            preferences.save({'voice_reference_audio': ''})
        assert preferences.save({'voice_provider': 'dashscope'}).voice_reference_audio == reference
    finally:
        store.close()


def test_wav_wire_format_and_pcm_rate():
    # 使用已知幅度的 PCM 编码向量核对封包、声道和采样率。
    pcm = array('h', [1200, -100, 200, -1300] * 400).tobytes()
    asr = pcm_wav(pcm, INPUT_RATE)
    with wave.open(BytesIO(asr), 'rb') as parsed:
        assert (parsed.getframerate(), parsed.getnchannels(), parsed.getsampwidth()) == (16000, 1, 2)
        assert parsed.readframes(parsed.getnframes()) == pcm
    assert _speaker_pcm(pcm_wav(pcm, OUTPUT_RATE)) == pcm
    assert len(_speaker_pcm(pcm_wav(pcm, 32000))) == 1200 * 2
