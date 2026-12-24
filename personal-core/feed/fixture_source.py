from datetime import date
import os
from pathlib import Path
import stat
from farm_core.store import _check_root


def _read(folder: Path, name: str, limit: int):
    _check_root(folder)
    path = folder / name
    attrs = path.lstat()
    if not stat.S_ISREG(attrs.st_mode) or attrs.st_nlink != 1 or attrs.st_uid != os.getuid():
        raise ValueError('invalid_file')
    fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
    with os.fdopen(fd, 'rb') as stream:
        before = os.fstat(fd)
        if not os.path.samestat(attrs, before) or before.st_size > limit:
            raise ValueError('file_changed_or_large')
        data = stream.read(limit+1)
        after = os.fstat(fd)
        if (len(data) != before.st_size or before.st_mtime_ns != after.st_mtime_ns
                or not os.path.samestat(after, path.lstat())):
            raise ValueError('file_changed_or_large')
        return data


def read_fixture(root, seal):
    # 仅接收测试进程拥有、无并发目录替换的临时私有根，不是通用文件服务。
    _check_root(root)
    if date.fromisoformat(seal.day).isoformat() != seal.day:
        raise ValueError('invalid_day')
    data = _read(root, 'seen_jobs.json', 4*1024*1024)
    report = None if seal.report_hash is None else _read(root/'digests', seal.day+'.md', 512*1024)
    return data, report
