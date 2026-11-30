import { test } from "@playwright/test";
import { formattedBoxTests } from "./formatted-box.tests.ts";

// The tests share one page, so trace screencast frames accumulate across the whole serial suite under load.
test.use({ trace: { mode: "retain-on-failure", screenshots: false } });

formattedBoxTests();
