"""Windows primitives for the WebUI workspace.

Win32 has no dir_fd. Hold each directory without FILE_SHARE_DELETE until
the operation completes, so an ancestor cannot be renamed or replaced.
Reject reparse points on the actual handle, including junctions.
"""
from __future__ import annotations

import ctypes
import msvcrt
import os
import stat
from contextlib import ExitStack, contextmanager
from ctypes import wintypes as win
from pathlib import Path

from app.backends.errors import BadRequest, Conflict

_kernel = ctypes.WinDLL("kernel32", use_last_error=True)
_create = _kernel.CreateFileW
_create.argtypes = (win.LPCWSTR, win.DWORD, win.DWORD, win.LPVOID,
                    win.DWORD, win.DWORD, win.HANDLE)
_create.restype = win.HANDLE
_close = _kernel.CloseHandle
_close.argtypes = (win.HANDLE,)
_info = _kernel.GetFileInformationByHandleEx
_info.argtypes = (win.HANDLE, ctypes.c_int, win.LPVOID, win.DWORD)
_replace = _kernel.ReplaceFileW
_replace.argtypes = (win.LPCWSTR, win.LPCWSTR, win.LPCWSTR, win.DWORD,
                     win.LPVOID, win.LPVOID)

_OPEN_REPARSE_POINT = 0x00200000
_BACKUP_SEMANTICS = 0x02000000
_FILE_READ_ATTRIBUTES = 0x80
_GENERIC_READ = 0x80000000
_OPEN_EXISTING = 3
_SHARE_READ_WRITE = 3
_FILE_ATTRIBUTE_TAG_INFO = 9


def validate(relative: Path):
    # Reject drive-relative paths, alternate streams, DOS devices and names
    # which Win32 would silently normalize after the hidden-path check.
    if relative.anchor or any(
            part.endswith((" ", ".")) or ":" in part or Path(part).is_reserved()
            for part in relative.parts):
        raise BadRequest("Invalid Windows file path.")


def _open(path: Path, *, directory: bool):
    flags = _OPEN_REPARSE_POINT | (_BACKUP_SEMANTICS if directory else 0)
    access = _FILE_READ_ATTRIBUTES if directory else _GENERIC_READ
    handle = _create(str(path), access, _SHARE_READ_WRITE, None, _OPEN_EXISTING, flags, None)
    if handle == win.HANDLE(-1).value:
        raise ctypes.WinError(ctypes.get_last_error())
    try:
        attributes = (win.DWORD * 2)()
        if not _info(handle, _FILE_ATTRIBUTE_TAG_INFO, attributes, ctypes.sizeof(attributes)):
            raise ctypes.WinError(ctypes.get_last_error())
        if attributes[0] & stat.FILE_ATTRIBUTE_REPARSE_POINT:
            raise BadRequest("Reparse points are not allowed.")
        if bool(attributes[0] & stat.FILE_ATTRIBUTE_DIRECTORY) != directory:
            raise BadRequest("Unexpected file type.")
        return handle
    except BaseException:
        _close(handle)
        raise


@contextmanager
def pin(directory: Path):
    handle = _open(directory, directory=True)
    try:
        yield
    finally:
        _close(handle)


@contextmanager
def parents(root: Path, target: Path, create: bool):
    with ExitStack() as stack:
        for parent in reversed(target.parents):
            if parent == Path(target.anchor):
                continue
            if create and root in parent.parents:
                parent.mkdir(exist_ok=True)
            stack.enter_context(pin(parent))
        yield


def read(path: Path):
    handle = _open(path, directory=False)
    try:
        fd = msvcrt.open_osfhandle(handle, os.O_RDONLY | os.O_BINARY)
    except BaseException:
        _close(handle)
        raise
    try:
        return os.fdopen(fd, "rb")
    except BaseException:
        os.close(fd)
        raise


def write(target, temporary, data, validate_original):
    # The caller holds the workspace lock and all ancestor handles.
    with temporary.open("xb") as output:
        try:
            output.write(data)
            output.flush()
            os.fsync(output.fileno())
        except BaseException:
            output.close()
            temporary.unlink(missing_ok=True)
            raise
    try:
        if validate_original is None:
            # Windows rename refuses to replace an existing destination.
            try:
                temporary.rename(target)
            except FileExistsError:
                raise Conflict("Upload destination changed during access.") from None
        else:
            validate_original()
            # Preserve the destination ACL. Fail if Windows cannot merge it.
            if not _replace(str(target), str(temporary), None, 0, None, None):
                raise ctypes.WinError(ctypes.get_last_error())
        return target.lstat()
    finally:
        temporary.unlink(missing_ok=True)


def delete(target: Path):
    info = target.lstat()
    if info.st_file_attributes & stat.FILE_ATTRIBUTE_REPARSE_POINT:
        raise BadRequest("Reparse points are not allowed.")
    if stat.S_ISDIR(info.st_mode):
        with pin(target):
            for child in target.iterdir():
                delete(child)
        target.rmdir()
    else:
        target.unlink()
