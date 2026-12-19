import { expect, test } from "@playwright/test";
import { registerMockedSignupTests } from "./helpers/signup-mocked.js";

registerMockedSignupTests(test, expect);
