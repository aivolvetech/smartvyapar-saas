# 02. First-Time Login & TOTP MFA

## Step 1: Receive Invitation Email
When Platform Admin creates your company tenant, you receive a single-use activation link by email. **Passwords are never sent in email.**

![Invitation Sent](screenshots/05-invitation-sent.png)

## Step 2: Activate Account & Create Password
1. Open the activation URL before expiry.
2. Confirm your email address and company name.
3. Enter a strong password and submit.

![Account Activation](screenshots/06-account-activation.png)

## Step 3: Sign In & Enroll TOTP MFA
1. Log in on the Client Portal sign-in screen.
2. Scan the QR code with an authenticator app (Google Authenticator, Authy, or Microsoft Authenticator) and enter the 6-digit code.
3. Save your backup codes securely offline.

![First Login](screenshots/07-first-login.png)
![TOTP MFA Enrollment](screenshots/08-mfa-enrollment.png)

> **Why MFA matters (`aal1` vs `aal2`):** Standard read operations work after login (`aal1`), while sensitive administrative actions (Setup changes, User/Role updates, Operational Bootstrap) require a verified MFA session (`aal2`).
