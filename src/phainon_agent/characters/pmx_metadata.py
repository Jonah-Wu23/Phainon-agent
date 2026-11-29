import struct
from dataclasses import dataclass
from pathlib import Path


@dataclass(frozen=True)
class PmxName:
    name: str
    english_name: str


@dataclass(frozen=True)
class PmxMetadata:
    name: str
    vertices: list[tuple[float, float, float]]
    indices: list[int]
    textures: list[str]
    bones: list[PmxName]
    morphs: list[PmxName]


class _Reader:
    def __init__(self, path: Path) -> None:
        self.path = path
        self.data = memoryview(path.read_bytes())
        self.offset = 0
        if self.take(4) != b"PMX ":
            raise ValueError(f"不是有效的 PMX 文件：{path}")
        version = self.take(4)
        self.is_v21 = version == struct.pack("<f", 2.1)
        if not self.is_v21 and version != struct.pack("<f", 2.0):
            raise ValueError(f"PMX 版本 {struct.unpack('<f', version)[0]:.2f} 暂不支持：{path}")
        header = self.take(self.unpack("<B")[0])
        if len(header) < 8:
            raise ValueError(f"PMX 文件头不完整：{path}")
        (
            encoding, self.extra_uv, self.vertex_index, self.texture_index,
            self.material_index, self.bone_index, self.morph_index, self.rigid_index,
        ) = header[:8]
        if encoding not in (0, 1) or self.extra_uv > 4 or any(
            size not in (1, 2, 4) for size in header[2:8]
        ):
            raise ValueError(f"PMX 文件头参数无效：{path}")
        self.encoding = ("utf-16-le", "utf-8")[encoding]

    def skip(self, size: int) -> None:
        self.offset += size
        if self.offset > len(self.data):
            raise ValueError(f"PMX 数据不完整：{self.path}")

    def take(self, size: int) -> memoryview:
        start = self.offset
        self.skip(size)
        return self.data[start:self.offset]

    def unpack(self, fmt: str) -> tuple:
        start = self.offset
        self.skip(struct.calcsize(fmt))
        return struct.unpack_from(fmt, self.data, start)

    def count(self) -> int:
        size, = self.unpack("<i")
        if size < 0:
            raise ValueError(f"PMX 数据长度无效：{self.path}")
        return size

    def text(self) -> str:
        return self.take(self.count()).tobytes().decode(self.encoding)

    def skip_text(self) -> None:
        self.skip(self.count())

    def names(self) -> PmxName:
        return PmxName(self.text(), self.text())

    def vertices(self) -> list[tuple[float, float, float]]:
        bone = self.bone_index
        # BDEF1、BDEF2、BDEF4、SDEF、QDEF 的权重字段长度。
        weights = (bone, 2 * bone + 4, 4 * bone + 16, 2 * bone + 40, 4 * bone + 16)
        vertices = []
        for _ in range(self.count()):
            vertices.append(self.unpack("<3f"))
            self.skip(20 + 16 * self.extra_uv)  # 法线、基础 UV、扩展 UV
            kind, = self.unpack("<B")
            if kind >= (5 if self.is_v21 else 4):
                raise ValueError(f"PMX 顶点权重类型无效：{kind}，{self.path}")
            self.skip(weights[kind] + 4)  # 权重与描边倍率
        return vertices

    def indices(self) -> list[int]:
        fmt = {1: "<B", 2: "<H", 4: "<I"}[self.vertex_index]
        return [index for index, in struct.iter_unpack(fmt, self.take(self.count() * self.vertex_index))]

    def skip_materials(self) -> None:
        for _ in range(self.count()):
            self.skip_text()
            self.skip_text()
            self.skip(66 + 2 * self.texture_index)
            shared_toon, = self.unpack("<B")
            if shared_toon not in (0, 1):
                raise ValueError(f"PMX Toon 贴图类型无效：{shared_toon}，{self.path}")
            self.skip(1 if shared_toon else self.texture_index)
            self.skip_text()
            self.skip(4)  # 材质所用面索引数

    def bone_names(self) -> list[PmxName]:
        bone = self.bone_index
        names = []
        for _ in range(self.count()):
            names.append(self.names())
            self.skip(16 + bone)  # 位置、父骨骼、变形层级
            flags, = self.unpack("<H")
            self.skip(bone if flags & 0x0001 else 12)  # 骨骼尾端索引或坐标偏移
            if flags & 0x0300:  # 附加旋转或位移
                self.skip(bone + 4)
            if flags & 0x0400:  # 固定轴
                self.skip(12)
            if flags & 0x0800:  # 局部坐标轴
                self.skip(24)
            if flags & 0x2000:  # 外部父级
                self.skip(4)
            if flags & 0x0020:  # IK
                self.skip(bone + 8)
                for _ in range(self.count()):
                    self.skip(bone)
                    limited, = self.unpack("<B")
                    if limited not in (0, 1):
                        raise ValueError(f"PMX IK 角度限制标志无效：{limited}，{self.path}")
                    if limited:
                        self.skip(24)
        return names

    def morph_names(self) -> list[PmxName]:
        # 按类型记录每个偏移项的字节数；翻转、冲量属于 PMX 2.1。
        sizes = (
            self.morph_index + 4, self.vertex_index + 12, self.bone_index + 28,
            *((self.vertex_index + 16,) * 5), self.material_index + 113,
            self.morph_index + 4, self.rigid_index + 25,
        )
        names = []
        for _ in range(self.count()):
            names.append(self.names())
            self.skip(1)  # 表情面板分类
            kind, = self.unpack("<B")
            if kind >= (len(sizes) if self.is_v21 else 9):
                raise ValueError(f"PMX morph 类型无效：{kind}，{self.path}")
            self.skip(self.count() * sizes[kind])
        return names


def read_pmx_metadata(path: Path) -> PmxMetadata:
    reader = _Reader(path)
    name = reader.text()
    for _ in range(3):
        reader.skip_text()  # 英文模型名及两种语言的说明
    vertices = reader.vertices()
    indices = reader.indices()
    if not vertices or not indices or len(indices) % 3:
        raise ValueError(f"PMX 未包含有效的三角网格：{path}")
    if max(indices) >= len(vertices):
        raise ValueError(f"PMX 面索引超出顶点范围：{path}")
    textures = [reader.text() for _ in range(reader.count())]
    reader.skip_materials()
    bones = reader.bone_names()
    morphs = reader.morph_names()
    return PmxMetadata(name, vertices, indices, textures, bones, morphs)
