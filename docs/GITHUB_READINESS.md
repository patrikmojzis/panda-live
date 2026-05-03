# GitHub Readiness

## Current Pairing Status

- Git author is configured globally on this machine.
- This folder is now initialized as a git repository.
- `gh` CLI was not installed when checked.
- GitHub Actions CI is configured for typecheck, build, production audit, and Compose config validation.
- Dependabot is configured for pnpm workspace packages and GitHub Actions.

Install GitHub CLI if you want repo creation and PR flow from the terminal:

```sh
brew install gh
gh auth login
```

## Before First Push

1. Initialize git if still missing: `git init`.
2. Confirm `.env` is ignored: `git check-ignore .env`.
3. Confirm no secrets are staged.
4. Run `pnpm typecheck`.
5. Run `pnpm build`.
6. Run `docker compose config`.
7. Run `pnpm db:setup` against a fresh local database.
8. Test email OTP with log fallback.
9. Test passkey setup.
10. Test Live start/stop.
11. Test Speechmatics streaming.
12. Test Gateway delivery.
13. Add at least one Gateway binding with `pnpm gateway:bind` for production-like routing.
14. Confirm `WEB_ORIGIN` matches the browser origin.
15. Confirm `BETTER_AUTH_URL` is HTTPS in production.
16. Confirm `PASSKEY_RP_ID=live.salespanda.app` in production.
17. Confirm `PASSKEY_ORIGIN=https://live.salespanda.app` in production.
18. Confirm no Gateway credentials are configured through env.
19. Confirm GitHub Actions and Dependabot are enabled on the repo.
20. Tag the first release only after a real meeting test.

## First Commit Shape

Recommended first commit message:

```text
Initial Panda Live app
```
