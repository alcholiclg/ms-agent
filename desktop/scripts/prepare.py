"""Assemble relocatable, native runtime resources on the target OS/CPU."""
import os
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path

DESKTOP = Path(__file__).resolve().parents[1]
ROOT = DESKTOP.parent
BACKEND = ROOT / 'webui/backend'
FRONTEND = ROOT / 'webui/frontend'
RUNTIME = DESKTOP / 'runtime'
VERSION = '3.12.16'


def run(*args, **kwargs):
    subprocess.run(args, cwd=ROOT, check=True, **kwargs)


def copy_tracked(name, target):
    paths = subprocess.check_output(
        ['git', 'ls-files', '-z', '--', name], cwd=ROOT).decode().split('\0')
    for path in filter(None, paths):
        src = ROOT / path
        if src.is_symlink() or src.name.startswith('.env'):
            raise ValueError(f'Unsafe runtime input {path}')
        dst = target / src.relative_to(ROOT / name)
        dst.parent.mkdir(parents=True, exist_ok=True)
        shutil.copyfile(src, dst)


def python_runtime(work):
    # Never bundle the developer's venv, editable install, user site or PATH.
    managed = work / 'managed'
    run('uv', 'python', 'install', VERSION, '--no-bin', '--install-dir', managed)
    source, = managed.glob(f'cpython-{VERSION}-*')
    python = RUNTIME / 'python'
    shutil.copytree(source, python, symlinks=True, ignore=shutil.ignore_patterns(
        'site-packages', '__pycache__', '*.pyc', 'Scripts', 'include', 'share',
        'pkgconfig', 'pip', 'pip3*', 'pydoc3*', 'idle3*', '2to3*', 'python*-config'))
    exe = python / ('python.exe' if os.name == 'nt' else 'bin/python3.12')
    requirements = work / 'requirements.txt'
    run('uv', 'export', '--project', BACKEND, '--locked', '--no-dev',
        '--no-emit-project', '--no-emit-package', 'ms-agent', '-o', requirements,
        stdout=subprocess.DEVNULL)
    packages = RUNTIME / 'packages'
    # Use a scratch target. Generated console scripts contain absolute paths.
    run('uv', 'pip', 'install', '--python', exe, '--target', packages,
        '--no-deps', '--require-hashes', '-r', requirements,
        '--link-mode', 'copy')
    for folder in ('bin', 'Scripts'):
        if (packages / folder).is_dir():
            shutil.rmtree(packages / folder)
    copy_tracked('ms_agent', packages / 'ms_agent')
    copy_tracked('ms-agent-skills', packages / 'ms_agent/skills/ms-agent')
    copy_tracked('webui/backend/app', packages / 'app')
    shutil.copyfile(DESKTOP / 'backend.py', RUNTIME / 'backend.py')
    shutil.copyfile(ROOT / 'LICENSE', RUNTIME / 'LICENSE')
    if sys.platform == 'linux':
        run(exe, '-I', '-B', '-c',
            'import sys; sys.path.insert(0, sys.argv[1]); from PIL import Image; '
            'Image.open(sys.argv[2]).resize((512, 512), Image.Resampling.LANCZOS).save(sys.argv[3])',
            packages, DESKTOP / 'out/logo.png', DESKTOP / 'out/icon.png')
    run(exe, '-I', '-B', '-X', 'utf8', RUNTIME / 'backend.py', '--check',
        env={**os.environ, 'MS_AGENT_HOME': str(work / 'empty-home')})


def frontend_runtime():
    sys.path.insert(0, str(BACKEND))
    from app.frontend import validate_build
    validate_build(FRONTEND)
    trace = FRONTEND / 'build-runtime'
    validate_build(trace, check_sources=False)
    for file in ('build/webui-build.json', 'server.js', 'package.json'):
        if (trace / file).read_bytes() != (FRONTEND / file).read_bytes():
            raise ValueError('Stale runtime, run pnpm build:image')
    target = RUNTIME / 'frontend'
    for name in ('build', 'node_modules'):
        shutil.copytree(trace / name, target / name, symlinks=True)
    for name in ('server.js', 'package.json'):
        shutil.copyfile(trace / name, target / name)


def main():
    if RUNTIME.is_symlink() or RUNTIME.is_junction():
        raise ValueError('Refusing symlinked runtime')
    if RUNTIME.exists():
        shutil.rmtree(RUNTIME)
    RUNTIME.mkdir()
    frontend_runtime()
    with tempfile.TemporaryDirectory() as temp:
        python_runtime(Path(temp))
    for f in RUNTIME.rglob('*'):
        if (f.name.lower().startswith('.env') or
                f.name.lower() in {'.npmrc', '.pypirc', '.git', '.venv', 'credentials.json',
                                   'direct_url.json', '.ms_agent', '.ms_agent.secrets'} or
                f.suffix.lower() in {'.key', '.p12', '.pfx', '.node'}):
            raise ValueError(f'Unexpected runtime input: {f.name}')
        if f.is_junction() or (f.is_symlink() and (
                os.name == 'nt' or os.path.isabs(os.readlink(f)) or
                not f.resolve(strict=True).is_relative_to(RUNTIME))):
            raise ValueError(f'Non-portable symlink: {f.relative_to(RUNTIME)}')


if __name__ == '__main__':
    main()
