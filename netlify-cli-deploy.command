#!/bin/bash
# netlify-cli-deploy.command — RETIRED. Manual production deploys are no longer supported.

cat <<'MSG'
=== TchotchoPay: manual deployment has been retired ===

This script no longer deploys anything. Production releases now go only
through the GitHub-to-Netlify workflow:

  1. Make your change on a separate branch.
  2. Open a pull request on GitHub (fedner1234/tchotchopay).
  3. Check the Netlify Deploy Preview that the pull request creates.
  4. After review and approval, merge the pull request into main.
     Netlify then builds and publishes production automatically.

Do not upload files to production from a personal computer.
Nothing was deployed.
MSG

echo ""
read -p "Press Enter to close..."
exit 0
