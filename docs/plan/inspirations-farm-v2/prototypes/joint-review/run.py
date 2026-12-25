"""Run only the independent, synthetic joint checks on a clean HEAD copy."""
import os
from pathlib import Path
import shutil
import subprocess
import sys
from tempfile import TemporaryDirectory

HERE = Path(__file__).resolve().parent
REPO = HERE.parents[4]
APP = 'inspirations-farm-app'


def main():
    env = {k: v for k, v in os.environ.items() if k in (
        'HOME', 'PATH', 'LANG', 'LC_ALL', 'TZ', 'PLAYWRIGHT_BROWSERS_PATH', 'XDG_CACHE_HOME')}
    env.update(NEXT_TELEMETRY_DISABLED='1', npm_config_offline='true', RESEARCH_E2E_MODE='enabled')
    with TemporaryDirectory(prefix='farm-review-') as tmp:
        stage = Path(tmp).resolve()
        env['TMPDIR'] = str(stage)
        head = subprocess.check_output(['git', 'rev-parse', 'HEAD'], cwd=REPO, text=True).strip()
        print('Product snapshot:', head, ' (uncommitted changes excluded)', flush=True)
        subprocess.run(['git', 'archive', '-o', str(stage / 'src.tar'), head,
                        APP, 'personal-core', 'ops', 'scripts'], cwd=REPO, check=True)
        subprocess.run(['tar', '-xf', 'src.tar'], cwd=stage, check=True)
        cwd = stage / APP
        subprocess.run(['cp', '-a', '--reflink=auto', str(REPO / APP / 'node_modules'), '.'],
                       cwd=cwd, check=True)
        for filename in ('review.config.ts', 'combined.py', 'vault.cjs'):
            shutil.copyfile(HERE / filename, cwd / filename)
        for filename in ('joint.spec.ts', 'dual.spec.ts'):
            shutil.copyfile(HERE / filename, cwd / 'tests/e2e' / filename)
        env['FARM_NEXT_DIST_DIR'] = '.next-research'
        subprocess.run(['npm', 'run', 'build'], cwd=cwd, env=env, check=True)
        failed = False
        for group in ['joint', 'dual']:
            result = subprocess.run(['./node_modules/.bin/playwright', 'test', '-c', 'review.config.ts'],
                                    cwd=cwd, env={**env, 'PROBE_GROUP': group})
            failed |= result.returncode != 0
        return int(failed)


if __name__ == '__main__':
    sys.exit(main())
