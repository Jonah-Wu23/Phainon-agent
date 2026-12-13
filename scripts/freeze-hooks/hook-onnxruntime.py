from pathlib import Path

from PyInstaller.utils.hooks import collect_dynamic_libs

# Silero 明确使用 CPUExecutionProvider，发布包只需要主库和共享接口。
binaries = [
    (source, destination)
    for source, destination in collect_dynamic_libs('onnxruntime')
    if Path(source).name.lower() in {'onnxruntime.dll', 'onnxruntime_providers_shared.dll'}
]
