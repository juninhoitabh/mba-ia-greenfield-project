---
subproject: backend
runner: jest+supertest
scope: phase-03-videos
si: SI-03.12
target_file: test/video-delivery.e2e-spec.ts
---

# Video details, streaming and download — Test Plan

## Application Overview

Anyone with the URL of a `ready` video reads its details, plays it and downloads it. The API answers with a redirect to a signed address, and the object storage serves the bytes, including partial ranges. In any other state the video does not exist.

## Test Scenarios

### 1. Deliver a ready video

**Setup:** `beforeEach` clears the test database; bootstrap with `Test.createTestingModule({ imports: [AppModule] })`, the global pipe and filters of `main.ts`, and the real PostgreSQL, MinIO and Redis

#### 1.1. returns-details

**Covers AC:** #1, #5
**Source:** auto
**Last sync:** 2026-12-30T16:30:29Z

**Steps:**
  1. Read `GET /videos/{publicId}` of a `ready` video without an access token
    - expect: status `200` with exactly the fields of the contract
    - expect: no field with the internal ID, storage key or upload ID
  2. Read `thumbnail_url`
    - expect: storage answers `200` with a JPEG

#### 1.2. streams-by-range

**Covers AC:** #2
**Source:** auto
**Last sync:** 2026-12-30T16:30:29Z

**Steps:**
  1. Request `GET /videos/{publicId}/stream`
    - expect: status `302` with `Cache-Control: no-store`
  2. Follow the address with `Range: bytes=0-1023`
    - expect: storage answers `206` with `Content-Range` and exactly the first 1024 bytes

#### 1.3. downloads-original

**Covers AC:** #3
**Source:** auto
**Last sync:** 2026-12-30T16:30:29Z

**Steps:**
  1. Request `GET /videos/{publicId}/download` and follow the address
    - expect: status `302`, then `200`
    - expect: `Content-Disposition` is `attachment` with the original name
    - expect: bytes equal to the ones sent

### 2. Hide everything else

**Setup:** `beforeEach` clears the test database; bootstrap with `Test.createTestingModule({ imports: [AppModule] })`, the global pipe and filters of `main.ts`, and the real PostgreSQL, MinIO and Redis

#### 2.1. hides-videos-not-ready

**Covers AC:** #4
**Source:** auto
**Last sync:** 2026-12-30T16:30:29Z

**Steps:**
  1. Call the three endpoints for videos in `draft`, `processing` and `error`, and for an unknown ID
    - expect: status `404` with `error: "VIDEO_NOT_FOUND"` in every case
