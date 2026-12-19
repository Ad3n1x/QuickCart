import { expect, test } from "@playwright/test";
import { registerMockedSignupTests } from "../../tests/e2e/helpers/signup-mocked.js";

registerMockedSignupTests(test, expect);
