import 'dotenv/config';

// Keeps the suites away from the data of a running API or worker.
process.env.DB_NAME = 'streamtube_test';
process.env.S3_BUCKET = 'streamtube-videos-test';
process.env.QUEUE_PREFIX = 'streamtube-test';
