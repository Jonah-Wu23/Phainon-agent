from collections.abc import AsyncIterable, AsyncIterator
from pathlib import Path

import numpy as np
import onnxruntime as ort

from .contracts import INPUT_RATE

_FRAME_BYTES = 512 * 2


class SileroVad:
    def __init__(self, model_path: Path) -> None:
        options = ort.SessionOptions()
        options.intra_op_num_threads = 1
        options.inter_op_num_threads = 1
        self._model = ort.InferenceSession(
            str(model_path), sess_options=options, providers=['CPUExecutionProvider'],
        )

    async def frames(self, audio: AsyncIterable[bytes]) -> AsyncIterator[tuple[bytes, float]]:
        state = np.zeros((2, 1, 128), dtype=np.float32)
        rate = np.array(INPUT_RATE, dtype=np.int64)
        remaining = b''
        async for chunk in audio:
            remaining += chunk
            while len(remaining) >= _FRAME_BYTES:
                frame, remaining = remaining[:_FRAME_BYTES], remaining[_FRAME_BYTES:]
                data = np.frombuffer(frame, dtype='<i2').astype(np.float32).reshape(1, -1) / 32768
                probability, state = self._model.run(
                    ['output', 'stateN'], {'input': data, 'state': state, 'sr': rate},
                )
                yield frame, float(probability[0][0])
