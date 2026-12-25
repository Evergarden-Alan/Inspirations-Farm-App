"""Run the new browser scenarios on a clean HEAD using the existing synthetic harness."""
from pathlib import Path
from tempfile import TemporaryDirectory
import os
import shutil
import subprocess

HERE = Path(__file__).resolve().parent
REPO = HERE.parents[4]
BASE = HERE.parent / 'joint-review'
APP = 'inspirations-farm-app'


def main():
    env = {k: v for k, v in os.environ.items() if k in (
        'HOME', 'PATH', 'LANG', 'LC_ALL', 'TZ', 'PLAYWRIGHT_BROWSERS_PATH', 'XDG_CACHE_HOME')}
    env.update(NEXT_TELEMETRY_DISABLED='1', npm_config_offline='true',
               RESEARCH_E2E_MODE='enabled', FARM_NEXT_DIST_DIR='.next-research')
    with TemporaryDirectory(prefix='farm-continuity-') as tmp:
        stage = Path(tmp).resolve()
        env['TMPDIR'] = str(stage)
        head = subprocess.check_output(['git', 'rev-parse', 'HEAD'], cwd=REPO, text=True).strip()
        print('Product snapshot:', head, '(uncommitted changes excluded)', flush=True)
        subprocess.run(['git', 'archive', '-o', str(stage / 'src.tar'), head,
                        APP, 'personal-core', 'ops', 'scripts'], cwd=REPO, check=True)
        subprocess.run(['tar', '-xf', 'src.tar'], cwd=stage, check=True)
        cwd = stage / APP
        subprocess.run(['cp', '-a', '--reflink=auto', str(REPO / APP / 'node_modules'), '.'],
                       cwd=cwd, check=True)
        for name in ('review.config.ts', 'vault.cjs'):
            shutil.copyfile(BASE / name, cwd / name)
        # The original config selects joint.spec.ts inside this temporary copy only.
        shutil.copyfile(HERE / 'continuity.spec.ts', cwd / 'tests/e2e/joint.spec.ts')
        subprocess.run(['npm', 'run', 'build'], cwd=cwd, env=env, check=True)
        return subprocess.run(['./node_modules/.bin/playwright', 'test', '-c', 'review.config.ts'],
                              cwd=cwd, env=env).returncode


if __name__ == '__main__':
    raise SystemExit(main())
