"""Deterministic, portable packaging of the two allowlisted deploy artifacts."""
import gzip
import io
import os
import pathlib
import tarfile

root = pathlib.Path.cwd()
paths = ['.openai/hosting.json', 'dist/server/index.js']
contents = []
for name in paths:
    path = root / name
    if path.is_symlink() or not path.is_file() or any(p.is_symlink() for p in path.parents if p != root.parent):
        raise ValueError('Release artifact must be a regular, non-symlink file: ' + name)
    contents.append((name, path.read_bytes()))
output = root / 'dist/release.tar.gz'
output.parent.mkdir(exist_ok=True)
with output.open('wb') as raw:
    with gzip.GzipFile(filename='', mode='wb', fileobj=raw, mtime=0) as zipped:
        with tarfile.open(fileobj=zipped, mode='w', format=tarfile.USTAR_FORMAT) as archive:
            for name, data in contents:
                entry = tarfile.TarInfo(name)
                entry.size = len(data)
                entry.mode = 0o644
                entry.uid = entry.gid = entry.mtime = 0
                entry.uname = entry.gname = ''
                archive.addfile(entry, io.BytesIO(data))
