"""Preference config validation and reading (B2)."""
import json

from .policy import DEFAULT_CONFIG, validate_preferences


def validate_config(config):
    return validate_preferences(config)


def read_preferences(db, rev=None):
    """Read preferences inside an existing transaction; returns (rev, config)."""
    if rev is None:
        row = db.execute('SELECT rev,config_json FROM rs_pref ORDER BY rev DESC LIMIT 1').fetchone()
    else:
        row = db.execute('SELECT rev,config_json FROM rs_pref WHERE rev=?', (rev,)).fetchone()
    if row is None:
        return None, dict(DEFAULT_CONFIG)
    return row[0], json.loads(row[1])
