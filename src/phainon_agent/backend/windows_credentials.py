import ctypes
import os
from ctypes import wintypes
from functools import lru_cache

_UI_FORBIDDEN = 0x1


class _Blob(ctypes.Structure):
    _fields_ = [('size', wintypes.DWORD), ('data', ctypes.POINTER(ctypes.c_ubyte))]

    @classmethod
    def from_buffer(cls, buffer):
        return cls(ctypes.sizeof(buffer), ctypes.cast(buffer, ctypes.POINTER(ctypes.c_ubyte)))


@lru_cache(maxsize=1)
def _functions():
    if os.name != 'nt':
        raise OSError('保存连接密钥需要 Windows 当前用户的凭据保护')
    crypt = ctypes.WinDLL('crypt32', use_last_error=True)
    kernel = ctypes.WinDLL('kernel32', use_last_error=True)
    blob = ctypes.POINTER(_Blob)
    common = (blob, ctypes.c_void_p, blob, ctypes.c_void_p,
              ctypes.c_void_p, wintypes.DWORD, blob)
    protect = crypt.CryptProtectData
    unprotect = crypt.CryptUnprotectData
    for function in (protect, unprotect):
        function.argtypes = common
        function.restype = wintypes.BOOL
    free = kernel.LocalFree
    free.argtypes = (ctypes.c_void_p,)
    free.restype = ctypes.c_void_p
    return protect, unprotect, free


def _transform(value: bytes, scope: str, *, decrypt: bool) -> bytes:
    protect, unprotect, free = _functions()
    source = (ctypes.c_ubyte * len(value)).from_buffer_copy(value)
    context = ('PhainonAgent.connection:' + scope).encode('ascii')
    entropy = (ctypes.c_ubyte * len(context)).from_buffer_copy(context)
    source_blob = _Blob.from_buffer(source)
    entropy_blob = _Blob.from_buffer(entropy)
    output = _Blob()
    try:
        action = unprotect if decrypt else protect
        # 只使用当前 Windows 用户范围；不请求机器范围或弹窗。
        if not action(ctypes.byref(source_blob), None, ctypes.byref(entropy_blob), None,
                      None, _UI_FORBIDDEN, ctypes.byref(output)):
            raise ctypes.WinError(ctypes.get_last_error())
        return ctypes.string_at(output.data, output.size)
    finally:
        ctypes.memset(source, 0, len(value))
        if output.data:
            ctypes.memset(output.data, 0, output.size)
            free(output.data)


def protect_key(value: str, scope: str) -> bytes:
    return _transform(value.encode('utf-8'), scope, decrypt=False)


def recover_key(value: bytes, scope: str) -> str:
    return _transform(value, scope, decrypt=True).decode('utf-8')
