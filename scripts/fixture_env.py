import os


def fixture_env(suffix, *default):
    name = f"HATAGO_TEST_{suffix}"
    legacy = f"SELF_HOST_TEST_{suffix}"
    if name not in os.environ and legacy in os.environ:
        name = legacy
    return os.environ.get(name, *default) if default else os.environ[name]
