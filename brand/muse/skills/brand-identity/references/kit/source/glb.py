"""Write a Calathus card as a glTF 2.0 binary (.glb): a thin rounded slab with a textured front,
a textured back and a dark edge. Units are metres; the lg card (218 x 312 px) maps to 0.218 x 0.312 m.
No dependencies beyond numpy and Pillow.
"""
import io, json, math, struct
import numpy as np
from PIL import Image


def rounded_outline(w, h, r, seg=10):
    pts = []
    corners = [(w / 2 - r, h / 2 - r, 0), (-w / 2 + r, h / 2 - r, 90), (-w / 2 + r, -h / 2 + r, 180), (w / 2 - r, -h / 2 + r, 270)]
    for cx, cy, a0 in corners:  # counter-clockwise, starting at the top right
        for k in range(seg + 1):
            a = math.radians(a0 + 90 * k / seg)
            pts.append((cx + r * math.cos(a), cy + r * math.sin(a)))
    return np.array(pts, np.float32)


def card_mesh(w, h, r, t):
    o = rounded_outline(w, h, r)
    n = len(o)
    prims = {}
    # front (+z): centre fan
    P = np.vstack([[0, 0], o])
    pos = np.c_[P, np.full(len(P), t / 2)]
    uv = np.c_[(P[:, 0] + w / 2) / w, (h / 2 - P[:, 1]) / h]
    nor = np.tile([0, 0, 1], (len(P), 1))
    idx = []
    for i in range(n):
        idx += [0, 1 + i, 1 + (i + 1) % n]
    prims['front'] = (pos, nor, uv, np.array(idx, np.uint32))
    # back (-z): mirrored u so the back image reads correctly from behind
    pos = np.c_[P, np.full(len(P), -t / 2)]
    uv = np.c_[(w / 2 - P[:, 0]) / w, (h / 2 - P[:, 1]) / h]
    nor = np.tile([0, 0, -1], (len(P), 1))
    idx = []
    for i in range(n):
        idx += [0, 1 + (i + 1) % n, 1 + i]
    prims['back'] = (pos, nor, uv, np.array(idx, np.uint32))
    # edge: a quad per outline segment, outward normals
    pos, nor, uv, idx = [], [], [], []
    for i in range(n):
        a, b = o[i], o[(i + 1) % n]
        e = b - a
        nn = np.array([e[1], -e[0], 0.0])
        nn /= np.linalg.norm(nn) + 1e-9
        base = len(pos)
        for p, z in ((a, t / 2), (b, t / 2), (b, -t / 2), (a, -t / 2)):
            pos.append([p[0], p[1], z])
            nor.append(nn)
            uv.append([0, 0])
        idx += [base, base + 2, base + 1, base, base + 3, base + 2]
    prims['edge'] = (np.array(pos, np.float32), np.array(nor, np.float32), np.array(uv, np.float32), np.array(idx, np.uint32))
    return prims


def write_glb(path, front_img, back_img, name, w=0.218, h=0.312, r=0.022, t=0.0024, edge_rgb=(0.04, 0.05, 0.045)):
    prims = card_mesh(w, h, r, t)
    bin_ = bytearray()
    views, accs = [], []

    def add_view(data, target=None):
        while len(bin_) % 4:
            bin_.append(0)
        off = len(bin_)
        bin_.extend(data)
        v = {'buffer': 0, 'byteOffset': off, 'byteLength': len(data)}
        if target:
            v['target'] = target
        views.append(v)
        return len(views) - 1

    def add_acc(arr, typ, ctype, target):
        arr = np.ascontiguousarray(arr)
        vi = add_view(arr.tobytes(), target)
        a = {'bufferView': vi, 'componentType': ctype, 'count': int(arr.shape[0]), 'type': typ}
        if typ == 'VEC3' and ctype == 5126:
            a['min'] = arr.min(0).tolist()
            a['max'] = arr.max(0).tolist()
        accs.append(a)
        return len(accs) - 1

    def img_bytes(im):
        b = io.BytesIO()
        bg = Image.new('RGB', im.size, (0, 0, 0))
        bg.paste(im.convert('RGBA'), mask=im.convert('RGBA').split()[3])
        bg.save(b, 'JPEG', quality=92)
        return b.getvalue()

    images = [{'bufferView': add_view(img_bytes(front_img)), 'mimeType': 'image/jpeg', 'name': f'{name}-front'},
              {'bufferView': add_view(img_bytes(back_img)), 'mimeType': 'image/jpeg', 'name': f'{name}-back'}]
    materials = [
        {'name': 'front', 'pbrMetallicRoughness': {'baseColorTexture': {'index': 0}, 'metallicFactor': 0.0, 'roughnessFactor': 0.42}},
        {'name': 'back', 'pbrMetallicRoughness': {'baseColorTexture': {'index': 1}, 'metallicFactor': 0.0, 'roughnessFactor': 0.5}},
        {'name': 'edge', 'pbrMetallicRoughness': {'baseColorFactor': [*edge_rgb, 1.0], 'metallicFactor': 0.0, 'roughnessFactor': 0.6}},
    ]
    primitives = []
    for mi, key in enumerate(['front', 'back', 'edge']):
        pos, nor, uv, idx = prims[key]
        primitives.append({
            'attributes': {'POSITION': add_acc(pos.astype(np.float32), 'VEC3', 5126, 34962),
                           'NORMAL': add_acc(nor.astype(np.float32), 'VEC3', 5126, 34962),
                           'TEXCOORD_0': add_acc(uv.astype(np.float32), 'VEC2', 5126, 34962)},
            'indices': add_acc(idx.astype(np.uint32), 'SCALAR', 5125, 34963),
            'material': mi})
    while len(bin_) % 4:
        bin_.append(0)
    gltf = {
        'asset': {'version': '2.0', 'generator': 'calathus-brand glb.py'},
        'scene': 0, 'scenes': [{'nodes': [0]}],
        'nodes': [{'mesh': 0, 'name': name}],
        'meshes': [{'name': name, 'primitives': primitives}],
        'materials': materials,
        'textures': [{'source': 0, 'sampler': 0}, {'source': 1, 'sampler': 0}],
        'samplers': [{'magFilter': 9729, 'minFilter': 9987, 'wrapS': 33071, 'wrapT': 33071}],
        'images': images,
        'buffers': [{'byteLength': len(bin_)}],
        'bufferViews': views, 'accessors': accs,
    }
    js = json.dumps(gltf, separators=(',', ':')).encode()
    js += b' ' * ((4 - len(js) % 4) % 4)
    total = 12 + 8 + len(js) + 8 + len(bin_)
    with open(path, 'wb') as f:
        f.write(struct.pack('<4sII', b'glTF', 2, total))
        f.write(struct.pack('<I4s', len(js), b'JSON'))
        f.write(js)
        f.write(struct.pack('<I4s', len(bin_), b'BIN\x00'))
        f.write(bin_)
