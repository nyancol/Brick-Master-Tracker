# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.0.0/).

## [0.4.0] - 2026-12-02

### Added

- `write:bricks` resource scope: bearer tokens with `write:bricks` can now
  transfer/seize bricks and post chronicle comments; all other writes
  remain session-only.

### Fixed

- Failing SAST gate on main: pinned `opencode.yml` actions to SHAs and
  added `min-release-age` to `.npmrc`.

## [Unreleased]

## [0.3.0] - 2026-12-01

### Added

- DevOps framework port: betterleaks pre-commit secret scan, Semgrep SAST,
  Conventional Commits hooks, Dependabot, PR/issue templates, CI/SAST/
  release-SBOM/preprod-preview workflows, spec-gated Orca workflow with
  ops runbooks (observe/preview/incident/data/runner/ship).
