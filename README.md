# AppLaunchFlow screenshot export for Bitrise

Use Node 24.12 or later. Add the git Step `git::https://github.com/ynnickw/bitrise-step-applaunchflow.git@1.0.0` after checkout. Set ALF_API_KEY as a protected secret with project-scoped export and read access, ALF_PROJECT_ID to your project UUID, ALF_LANGUAGES to the saved locale codes and ALF_FORMATS to ios.phone.6.9,android.phone. Exports consume allowance. Check ALF_IOS_PATH and ALF_ANDROID_PATH before deploying. Run only on trusted branches.

[AppLaunchFlow](https://www.applaunchflow.com/) · [API guide](https://dashboard.applaunchflow.com/docs/api) · [Store screenshot sizes](https://www.applaunchflow.com/app-store-screenshot-sizes)
