#!/bin/bash
# The former installation path could bypass verified release and approval checks.
printf '%s\n' 'Production deployment is on HOLD. See docs/RELEASE.md.' >&2
exit 64
