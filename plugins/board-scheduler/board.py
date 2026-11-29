"""Runtime plugin entry point for the existing board scheduler."""
from mco.runtime.scheduler_child import main


if __name__ == "__main__":
    raise SystemExit(main(["--plugin"]))
