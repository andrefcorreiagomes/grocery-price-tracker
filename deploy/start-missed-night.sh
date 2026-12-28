#!/bin/bash
# Run on the server once, each time it starts (28 December 2026): when it was
# off at 00:05, the night never began, and its prices would be lost.
#
# Only before noon: a night takes 9 to 10 hours, and must end before the next
# one. Only when today's night never began: one that was cut off half-way is not
# begun again, which would ask the stores for everything twice.

PROJECT="${PROJECT:-$(cd "$(dirname "$0")/.." && pwd)}"
cd "$PROJECT" || exit 1
now=$((10#$(date +%H%M)))
if [ "$now" -lt 5 ]; then echo "before 00:05: tonight's will start by itself"; exit 0; fi
if [ "$now" -ge 1200 ]; then echo "after noon: too late to start today's night"; exit 0; fi
if compgen -G "logs/nightly-$(date +%F)-*" >/dev/null; then echo "today's night already began"; exit 0; fi
# "activating": the timer has just started it, and it is still updating the code.
case "$(systemctl show -p ActiveState --value grocery-nightly.service)" in
  inactive | failed) ;;
  *) echo "the night is already starting"; exit 0 ;;
esac
echo "the server was off at 00:05: starting today's night now"
sudo systemctl start --no-block grocery-nightly.service
