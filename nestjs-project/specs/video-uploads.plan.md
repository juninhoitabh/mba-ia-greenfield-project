---
subproject: backend
runner: jest+supertest
scope: phase-03-videos
si: SI-03.8
target_file: test/video-uploads.e2e-spec.ts
---

# Upload endpoints — Test Plan

## Application Overview

An authenticated user creates a draft with `POST /videos`, asks for signed part URLs, sends each part straight to the object storage and completes the upload. `GET /videos/{publicId}/upload` reports the state and allows resuming. Only the owner of the channel sees the upload; for anyone else it does not exist.

## Test Scenarios

### 1. Start an upload

**Setup:** `beforeEach` clears the test database; bootstrap with `Test.createTestingModule({ imports: [AppModule] })`, the global pipe and filters of `main.ts`, and the real PostgreSQL, MinIO and Redis

#### 1.1. creates-draft

**Covers AC:** #1
**Source:** auto
**Last sync:** 2026-12-30T16:30:29Z

**Steps:**
  1. Send `POST /videos` with a valid MP4 description
    - expect: status `201`
    - expect: body has `public_id` with 11 characters, `url` ending in it, `status: "draft"`, `part_size_bytes: 67108864` and the right `part_count`
    - expect: no field with the internal ID, storage key or upload ID

#### 1.2. rejects-invalid-body

**Covers AC:** #2
**Source:** auto
**Last sync:** 2026-12-30T16:30:29Z

**Steps:**
  1. Send `size_bytes` 10737418241, 0 and 1.5; `content_type: "video/quicktime"`; empty `filename`
    - expect: status `400` with `error: "VALIDATION_ERROR"` in every case

#### 1.3. accepts-maximum-size

**Covers AC:** #1
**Source:** auto
**Last sync:** 2026-12-30T16:30:29Z

**Steps:**
  1. Send `size_bytes: 10737418240`
    - expect: status `201` with `part_count: 160`
  2. Ask for parts 1–100 and 101–160
    - expect: status `200` in both calls
    - expect: 160 URLs, each with `size_bytes: 67108864`

### 2. Protect the upload

**Setup:** `beforeEach` clears the test database; bootstrap with `Test.createTestingModule({ imports: [AppModule] })`, the global pipe and filters of `main.ts`, and the real PostgreSQL, MinIO and Redis

#### 2.1. requires-token

**Covers AC:** #3
**Source:** auto
**Last sync:** 2026-12-30T16:30:29Z

**Steps:**
  1. Call the four endpoints without an access token
    - expect: status `401` in all of them

#### 2.2. hides-from-other-users

**Covers AC:** #4
**Source:** auto
**Last sync:** 2026-12-30T16:30:29Z

**Steps:**
  1. Create a draft with one user and call the three `{publicId}` endpoints with another
    - expect: status `404` with `error: "VIDEO_NOT_FOUND"` in all of them
    - expect: the draft of the owner is unchanged

### 3. Send and complete

**Setup:** `beforeEach` clears the test database; bootstrap with `Test.createTestingModule({ imports: [AppModule] })`, the global pipe and filters of `main.ts`, and the real PostgreSQL, MinIO and Redis

#### 3.1. rejects-part-out-of-range

**Covers AC:** #5
**Source:** auto
**Last sync:** 2026-12-30T16:30:29Z

**Steps:**
  1. Ask for a part above `part_count`
    - expect: status `400` with `error: "INVALID_PART_NUMBER"`
  2. Send an empty list, a repeated number and 101 numbers
    - expect: status `400` with `error: "VALIDATION_ERROR"` in every case

#### 3.2. completes-upload

**Covers AC:** #6
**Source:** auto
**Last sync:** 2026-12-30T16:30:29Z

**Steps:**
  1. Complete before sending any part
    - expect: status `409` with `error: "UPLOAD_INCOMPLETE"`
  2. Send the part to the signed URL and read the upload state
    - expect: storage answers `200`
    - expect: `uploaded_parts` is `[1]`
  3. Complete twice
    - expect: status `202` with `status: "processing"` in both calls
  4. Ask for a part URL again
    - expect: status `409` with `error: "UPLOAD_ALREADY_COMPLETED"`

#### 3.3. reports-expired-upload

**Covers AC:** #6
**Source:** auto
**Last sync:** 2026-12-30T16:30:29Z

**Steps:**
  1. Discard the multipart upload in storage and complete
    - expect: status `410` with `error: "UPLOAD_EXPIRED"`
  2. Read the upload state
    - expect: `status: "error"`, `failure_reason: "UPLOAD_EXPIRED"` and no uploaded parts

#### 3.4. is-not-rate-limited

**Covers AC:** #7
**Source:** auto
**Last sync:** 2026-12-30T16:30:29Z

**Steps:**
  1. Read the upload state 15 times in a row
    - expect: no response with status `429`
