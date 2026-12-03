# ImageFlow — Serverless Image Processing Pipeline on AWS

A step-by-step, beginner-friendly guide to recreate the ImageFlow project from an empty AWS account. This repository contains the backend Lambda source code, the Step Functions state machine definition, the frontend files, and the Kimo watermark image.

> **Implementation accuracy note:** The six Lambda source files in this repository were extracted from the project ZIP supplied for this guide. The Step Functions definition is included as a compatible definition for those Lambda input/output contracts; it was not exported from the live AWS account. Test it in your account before relying on it in production. The SNS topic is created as an optional extension; the supplied Lambda code does not currently publish SNS notifications.

---

## 1. Architecture overview

```text
Browser
  | POST /upload-url
  v
API Gateway (HTTP API) ---> GenerateUploadURL Lambda
  |                              |
  |                              +--> creates a presigned S3 PUT URL
  v
Browser -- PUT image using presigned URL --> S3 bucket: uploads/
                                                |
                                                | ObjectCreated event
                                                v
                                      S3 Event Notification
                                                |
                                                v
                                      SQS: image-processing-queue
                                                |
                                  Lambda event source mapping polls SQS
                                                |
                                                v
                                      StartImageProcessing Lambda
                                                |
                                      starts Step Functions execution
                                                |
                                                v
                                  ImageProcessingWorkflow (Standard)
                                      |                    |
                                      v                    v
                                ProcessImage        SaveImageMetadata
                                      |                    |
                                      v                    v
                               S3 outputs             DynamoDB record
                         thumbnails/ + watermarked/
                                      |
                         on task failure, MarkImageFailed
                                      |
                                      v
                                  DynamoDB FAILED status

Browser -- GET /images?objectKey=... --> API Gateway --> GetImageStatus Lambda
```

### Project preview

![ImageFlow landing page](images/frontend-home.jpg)

![Uploading an image and processing it](images/frontend-upload.jpg)

![Processed thumbnail and watermarked image](images/frontend-results.jpg)

### AWS resources and names used in this guide

| Resource                     | Name / value                                                                                                          |
| ---------------------------- | --------------------------------------------------------------------------------------------------------------------- |
| Region                       | `eu-west-1` (Europe/Ireland)                                                                                          |
| S3 bucket                    | `image-pipeline-source-unique123` (must be globally unique)                                                           |
| S3 prefixes                  | `uploads/`, `thumbnails/`, `watermarked/`, `assets/`                                                                  |
| Watermark object             | `assets/kimo-watermark-logo.png`                                                                                      |
| SQS main queue               | `image-processing-queue`                                                                                              |
| SQS dead-letter queue        | `image-processing-dlq`                                                                                                |
| DynamoDB table               | `ImageMetadata`                                                                                                       |
| DynamoDB partition key       | `imageId` (String)                                                                                                    |
| Step Functions state machine | `ImageProcessingWorkflow`                                                                                             |
| SNS topic (optional)         | `ImageProcessingNotifications`                                                                                        |
| API Gateway HTTP API         | `ImageFlowAPI`                                                                                                        |
| API routes                   | `POST /upload-url`, `GET /images`                                                                                     |
| Lambda functions             | `GenerateUploadURL`, `GetImageStatus`, `StartImageProcessing`, `ProcessImage`, `SaveImageMetadata`, `MarkImageFailed` |

**Important:** S3 bucket names are globally unique. If the example bucket name is unavailable, choose another name and update every matching bucket name in Lambda environment variables, IAM policies, CORS configuration, and test events.

## 2. Prerequisites

1. An AWS account with permission to create S3, SQS, Lambda, DynamoDB, Step Functions, API Gateway, SNS, CloudFront, and IAM resources.
2. Select `Europe (Ireland) eu-west-1` in the AWS Console region selector.
3. Download and unzip this repository.
4. Keep the folder structure intact.
5. Have the watermark image available at `assets/kimo-watermark-logo.png`.
6. Use a code editor such as Visual Studio Code.
7. Do not make the S3 buckets public. The browser uploads through a presigned URL.

Find your AWS Account ID from the account menu in the AWS Console. In the IAM policies below, replace `YOUR_ACCOUNT_ID` with that 12-digit value. Replace `YOUR_BUCKET_NAME` if you chose a different S3 bucket name.

---

## 3. Create the S3 bucket and folders

1. Open **AWS Console → S3**.
2. Select **Create bucket**.
3. Bucket name: `image-pipeline-source-unique123` (or your globally unique replacement).
4. AWS Region: `eu-west-1`.
5. Leave **Block all public access** enabled.
6. Keep Object Ownership as **Bucket owner enforced** unless your account requires another setting.
7. Select **Create bucket**.
8. Open the bucket and select **Create folder**. Create each of these four folders:
   - `uploads`
   - `thumbnails`
   - `watermarked`
   - `assets`
9. Open `assets/`, select **Upload**, and upload the logo file with the exact object key:
   `assets/kimo-watermark-logo.png`

The `ProcessImage` Lambda reads this exact key. If you use another filename or folder, update `LOGO_KEY` in that Lambda before deployment.

![S3 source bucket with the uploads, thumbnails, watermarked and assets folders](images/s3-source-bucket.jpg)

### 3.1 Configure S3 CORS

1. Open the bucket.
2. Select **Permissions → Cross-origin resource sharing (CORS) → Edit**.
3. Paste the configuration below.
4. Replace `YOUR_FRONTEND_CLOUDFRONT_DOMAIN` with the actual CloudFront hostname. Keep the two localhost origins only if you also test locally.
5. Save changes.

```json
[
  {
    "AllowedHeaders": ["*"],
    "AllowedMethods": ["GET", "PUT", "HEAD"],
    "AllowedOrigins": [
      "http://127.0.0.1:5500",
      "http://localhost:5500",
      "https://YOUR_FRONTEND_CLOUDFRONT_DOMAIN"
    ],
    "ExposeHeaders": ["ETag"],
    "MaxAgeSeconds": 3000
  }
]
```

CORS controls which browser origins may make cross-origin requests; it does not make the bucket public.

---

## 4. Create the DynamoDB table

1. Open **DynamoDB → Tables → Create table**.
2. Table name: `ImageMetadata`.
3. Partition key: `imageId`.
4. Key type: `String`.
5. Do not add a sort key.
6. Choose **On-demand / Pay-per-request** capacity for this learning project.
7. Select **Create table**.
8. Wait until the table status is **Active**.

The Lambda functions use the environment variable `TABLE_NAME=ImageMetadata`.

![DynamoDB ImageMetadata table](images/dynamodb-table.jpg)
![Example COMPLETED item stored in the ImageMetadata table](images/dynamodb-item.jpg)

---

## 5. Create the SQS queues

Create the dead-letter queue before the main queue.

### 5.1 Create the dead-letter queue

1. Open **Amazon SQS → Queues → Create queue**.
2. Queue type: **Standard**.
3. Name: `image-processing-dlq`.
4. Keep the remaining settings at their defaults for the initial build.
5. Select **Create queue**.
6. Open the queue and copy its ARN for reference.

![SQS dead-letter queue: image-processing-dlq](images/sqs-dlq.jpg)

### 5.2 Create the main queue

1. Select **Create queue** again.
2. Queue type: **Standard**.
3. Name: `image-processing-queue`.
4. In the Dead-letter queue section, enable the DLQ.
5. Select `image-processing-dlq`.
6. Set **Maximum receives** to `3`.
7. Create the queue.
8. Copy the main queue URL and ARN.

![SQS main queue: image-processing-queue](images/sqs-main-queue.jpg)

### 5.3 Allow the S3 bucket to send messages to the main queue

1. Open `image-processing-queue`.
2. Open **Access policy** and choose Edit.
3. Add the following resource policy. Replace `YOUR_ACCOUNT_ID` and, if necessary, the bucket name.

```json
{
  "Version": "2012-10-17",
  "Statement": [
    {
      "Sid": "AllowS3BucketToSendMessages",
      "Effect": "Allow",
      "Principal": { "Service": "s3.amazonaws.com" },
      "Action": "sqs:SendMessage",
      "Resource": "arn:aws:sqs:eu-west-1:YOUR_ACCOUNT_ID:image-processing-queue",
      "Condition": {
        "ArnLike": {
          "aws:SourceArn": "arn:aws:s3:::YOUR_BUCKET_NAME"
        },
        "StringEquals": {
          "aws:SourceAccount": "YOUR_ACCOUNT_ID"
        }
      }
    }
  ]
}
```

4. Save the policy.

---

## 6. Connect S3 events to SQS

1. Open **S3 → your bucket → Properties**.
2. Scroll to **Event notifications** and select **Create event notification**.
3. Event name: `UploadToProcessingQueue`.
4. Prefix: `uploads/`.
5. Under Event types, select **All object create events** (or the available PUT/create event types).
6. Destination: **SQS queue**.
7. Select `image-processing-queue`.
8. Save.

The `uploads/` prefix is essential. The processing Lambda writes new objects to `thumbnails/` and `watermarked/`; those output writes must not trigger another processing execution.

---

## 7. Create the Lambda functions — one function at a time

**Follow the creation, IAM, configuration, and code steps separately for every function below.** Each function gets its own execution role and only the permissions it needs. Do not create one shared role with every permission.

For every function, the AWS Console path begins at **Lambda → Functions → Create function → Author from scratch**. The specific settings and role policy are listed inside that function's own section so that you do not need to jump to a separate permissions chapter.

![The six Lambda functions of the pipeline](images/lambda-functions-list.jpg)

### 7.1 Lambda: `GenerateUploadURL`

**Purpose:** The frontend sends a filename and MIME type to this function. The function creates a short-lived presigned S3 PUT URL and returns it to the browser. The browser then uploads the image directly to S3.

#### A. Create its IAM execution role

1. Open **IAM → Roles → Create role**.
2. Trusted entity type: **AWS service**.
3. Use case: **Lambda**. Select **Next**.
4. Attach the AWS managed policy `AWSLambdaBasicExecutionRole` for CloudWatch Logs.
5. Select **Next**.
6. Role name: `ImageFlow-GenerateUploadURL-Role`.
7. Create the role.
8. Open the role → **Add permissions → Create inline policy → JSON**.
9. Paste this policy. It allows the function to sign uploads only to the `uploads/` prefix.

```json
{
  "Version": "2012-10-17",
  "Statement": [
    {
      "Sid": "AllowPresignedUploadsToUploadsPrefix",
      "Effect": "Allow",
      "Action": ["s3:PutObject"],
      "Resource": "arn:aws:s3:::YOUR_BUCKET_NAME/uploads/*"
    }
  ]
}
```

10. Select **Next**, name the policy `GenerateUploadURL-S3-PutUploads`, and create it.

#### B. Create the Lambda function

1. Open **Lambda → Functions → Create function**.
2. Select **Author from scratch**.
3. Function name: `GenerateUploadURL`.
4. Runtime: **Python 3.14** if available in your Region/account, matching the project runtime. If unavailable, select a supported Python runtime and test it.
5. Architecture: `x86_64`.
6. Expand **Change default execution role**.
7. Select **Use an existing role** and choose `ImageFlow-GenerateUploadURL-Role`.
8. Select **Create function**.
9. Open the **Code** tab and open `lambda_function.py`.
10. Replace the editor contents with the code below (also stored at `backend/lambda/GenerateUploadURL/lambda_function.py`).
11. Select **Deploy**.

#### C. Configure the function

- Memory: `128 MB`
- Timeout: `10 seconds`
- Environment variable: `BUCKET_NAME` = your bucket name (for example `image-pipeline-source-unique123`).

To set the variable: **Configuration → Environment variables → Edit → Add environment variable → Save**.

#### D. Code

```python
import json
import os
import uuid
import mimetypes
from urllib.parse import unquote

import boto3

s3 = boto3.client("s3")

BUCKET_NAME = os.environ["BUCKET_NAME"]

ALLOWED_TYPES = {
    "image/jpeg": ".jpg",
    "image/png": ".png",
    "image/webp": ".webp"
}


def response(status_code, body):
    return {
        "statusCode": status_code,
        "headers": {
            "Content-Type": "application/json"
        },
        "body": json.dumps(body)
    }


def lambda_handler(event, context):

    try:
        body = event.get("body", {})

        if isinstance(body, str):
            body = json.loads(body)

        file_name = body.get("fileName")
        content_type = body.get("contentType")

        if not file_name or not content_type:
            return response(400, {
                "message": "fileName and contentType are required"
            })

        if content_type not in ALLOWED_TYPES:
            return response(400, {
                "message": "Unsupported image type"
            })

        image_id = str(uuid.uuid4())

        extension = ALLOWED_TYPES[content_type]

        object_key = f"uploads/{image_id}{extension}"

        upload_url = s3.generate_presigned_url(
            ClientMethod="put_object",
            Params={
                "Bucket": BUCKET_NAME,
                "Key": object_key,
                "ContentType": content_type,
                "ServerSideEncryption": "AES256"
            },
            ExpiresIn=300
        )

        return response(200, {
            "imageId": image_id,
            "uploadUrl": upload_url,
            "objectKey": object_key,
            "expiresIn": 300,
            "method": "PUT",
            "contentType": content_type
        })

    except Exception as error:

        print("ERROR:", str(error))

        return response(500, {
            "message": "Could not generate upload URL"
        })

```

#### E. Test

1. Open **Test → Create new event**.
2. Event name: `GenerateUploadURL-Test`.
3. Use this event:

```json
{
  "body": "{\"fileName\":\"sample.jpg\",\"contentType\":\"image/jpeg\"}"
}
```

4. Save and select **Test**.
5. Expected result: HTTP-style `statusCode: 200`, with `imageId`, `uploadUrl`, `objectKey`, `expiresIn`, `method`, and `contentType`.
6. The returned URL is temporary. Do not publish it in GitHub, screenshots, or logs.

![GenerateUploadURL Lambda function with API Gateway trigger](images/lambda-generate-upload-url.jpg)

---

### 7.2 Lambda: `GetImageStatus`

**Purpose:** The frontend calls this function to find the processing status and the output object keys for a previously uploaded image. It searches DynamoDB using the original S3 object key.

#### A. Create its IAM execution role

1. Open **IAM → Roles → Create role**.
2. Trusted entity: **AWS service**; use case: **Lambda**.
3. Attach `AWSLambdaBasicExecutionRole`.
4. Role name: `ImageFlow-GetImageStatus-Role`.
5. Create the role.
6. Open it → **Add permissions → Create inline policy → JSON**.
7. Paste this policy, replacing `YOUR_ACCOUNT_ID`:

```json
{
  "Version": "2012-10-17",
  "Statement": [
    {
      "Sid": "ReadImageMetadata",
      "Effect": "Allow",
      "Action": ["dynamodb:Scan"],
      "Resource": "arn:aws:dynamodb:eu-west-1:YOUR_ACCOUNT_ID:table/ImageMetadata"
    }
  ]
}
```

8. Name the policy `GetImageStatus-DynamoDB-Scan` and create it.

#### B. Create the Lambda function

1. Open **Lambda → Functions → Create function**.
2. Choose **Author from scratch**.
3. Function name: `GetImageStatus`.
4. Runtime: Python 3.14 (or the compatible runtime selected for this project).
5. Architecture: `x86_64`.
6. Under execution role, choose **Use an existing role** → `ImageFlow-GetImageStatus-Role`.
7. Create the function.
8. In **Code → lambda_function.py**, replace all contents with the code below.
9. Select **Deploy**.

#### C. Configure the function

- Memory: `128 MB`
- Timeout: `15 seconds`
- Environment variable: `TABLE_NAME` = `ImageMetadata`

#### D. Code

```python
import json
import os
import boto3
from decimal import Decimal

from boto3.dynamodb.conditions import Attr
from botocore.exceptions import ClientError

dynamodb = boto3.resource("dynamodb")
table = dynamodb.Table(os.environ["TABLE_NAME"])


def decimal_default(obj):
    if isinstance(obj, Decimal):
        if obj % 1 == 0:
            return int(obj)
        return float(obj)

    raise TypeError(f"Type {type(obj)} not serializable")


def response(status_code, body):
    return {
        "statusCode": status_code,
        "headers": {
            "Content-Type": "application/json"
        },
        "body": json.dumps(body, default=decimal_default)
    }


def lambda_handler(event, context):

    try:
        query_params = event.get("queryStringParameters") or {}
        object_key = query_params.get("objectKey")

        if not object_key:
            return response(400, {
                "message": "Missing required query parameter: objectKey"
            })

        scan_kwargs = {
            "FilterExpression": Attr("originalKey").eq(object_key),
            "ConsistentRead": True
        }

        while True:
            result = table.scan(**scan_kwargs)

            items = result.get("Items", [])

            if items:
                item = items[0]

                return response(200, {
                    "imageId": item.get("imageId"),
                    "fileName": item.get("fileName"),
                    "originalKey": item.get("originalKey"),
                    "status": item.get("status"),
                    "thumbnailKey": item.get("thumbnailKey"),
                    "watermarkedKey": item.get("watermarkedKey"),
                    "width": item.get("width"),
                    "height": item.get("height"),
                    "processedAt": item.get("processedAt")
                })

            last_key = result.get("LastEvaluatedKey")

            if not last_key:
                break

            scan_kwargs["ExclusiveStartKey"] = last_key

        return response(404, {
            "message": "Image record not found yet",
            "originalKey": object_key
        })

    except ClientError as error:
        print("DynamoDB error:", str(error))

        return response(500, {
            "message": "Could not retrieve image status"
        })

    except Exception as error:
        print("Unexpected error:", str(error))

        return response(500, {
            "message": "Internal server error"
        })

```

#### E. Test

Use an existing object key from an uploaded image, for example:

```json
{
  "queryStringParameters": {
    "objectKey": "uploads/REPLACE_WITH_REAL_IMAGE.jpg"
  }
}
```

Expected result: `statusCode: 200` and a response containing `imageId`, `fileName`, `originalKey`, `status`, output keys, dimensions, and `processedAt`. If the image has not been processed yet, a `404` response with `Image record not found yet` is expected.

![GetImageStatus Lambda function with API Gateway trigger](images/lambda-get-image-status.jpg)

---

### 7.3 Lambda: `StartImageProcessing`

**Purpose:** This function is triggered by SQS. It reads S3 event messages, ignores non-upload events, creates a `PROCESSING` metadata record, and starts the Step Functions execution.

#### A. Create its IAM execution role

1. Open **IAM → Roles → Create role**.
2. Trusted entity: **AWS service**; use case: **Lambda**.
3. Attach both AWS managed policies:
   - `AWSLambdaBasicExecutionRole`
   - `AWSLambdaSQSQueueExecutionRole`
4. Role name: `ImageFlow-StartImageProcessing-Role`.
5. Create the role.
6. Open it → **Add permissions → Create inline policy → JSON**.
7. Paste the policy below. Replace `YOUR_ACCOUNT_ID` and later replace `YOUR_STATE_MACHINE_NAME` if you chose another state machine name.

```json
{
  "Version": "2012-10-17",
  "Statement": [
    {
      "Sid": "CreateInitialImageMetadata",
      "Effect": "Allow",
      "Action": ["dynamodb:PutItem"],
      "Resource": "arn:aws:dynamodb:eu-west-1:YOUR_ACCOUNT_ID:table/ImageMetadata"
    },
    {
      "Sid": "StartImageProcessingWorkflow",
      "Effect": "Allow",
      "Action": ["states:StartExecution"],
      "Resource": "arn:aws:states:eu-west-1:YOUR_ACCOUNT_ID:stateMachine:ImageProcessingWorkflow"
    }
  ]
}
```

8. Name the policy `StartImageProcessing-DynamoDB-and-StepFunctions`.
9. Create it. The SQS managed policy is required in addition to this inline policy because Lambda polls the queue on this function's behalf.

#### B. Create the Lambda function

1. Open **Lambda → Functions → Create function**.
2. Select **Author from scratch**.
3. Function name: `StartImageProcessing`.
4. Runtime: Python 3.14 (or the compatible runtime selected for the project).
5. Architecture: `x86_64`.
6. Choose **Use an existing role** → `ImageFlow-StartImageProcessing-Role`.
7. Create the function.
8. In **Code → lambda_function.py**, replace the contents with the code below.
9. Select **Deploy**.

#### C. Configure the function

- Memory: `128 MB`
- Timeout: `30 seconds`
- Environment variables:
  - `TABLE_NAME` = `ImageMetadata`
  - `STATE_MACHINE_ARN` = the ARN copied after creating `ImageProcessingWorkflow` in Section 8.

Create the function now; add `STATE_MACHINE_ARN` after the state machine exists.

#### D. Code

```python
import json
import os
import hashlib
import boto3

from datetime import datetime, timezone
from urllib.parse import unquote_plus
from botocore.exceptions import ClientError

stepfunctions = boto3.client("stepfunctions")
dynamodb = boto3.resource("dynamodb")

STATE_MACHINE_ARN = os.environ["STATE_MACHINE_ARN"]
TABLE_NAME = os.environ["TABLE_NAME"]

table = dynamodb.Table(TABLE_NAME)


def lambda_handler(event, context):

    for record in event.get("Records", []):

        body = json.loads(record["body"])

        # Ignore S3 test notification
        if "Event" in body and "Records" not in body:
            print("S3 test notification received")
            continue

        for s3_record in body.get("Records", []):

            event_name = s3_record.get("eventName", "")

            if not event_name.startswith("ObjectCreated:"):
                continue

            bucket = s3_record["s3"]["bucket"]["name"]

            key = unquote_plus(
                s3_record["s3"]["object"]["key"]
            )

            if not key.startswith("uploads/"):
                continue

            sequencer = s3_record["s3"]["object"].get(
                "sequencer", ""
            )

            unique_value = f"{bucket}:{key}:{sequencer}"

            image_id = hashlib.sha256(
                unique_value.encode()
            ).hexdigest()[:32]

            execution_input = {
                "imageId": image_id,
                "bucket": bucket,
                "key": key
            }

            # Create initial metadata record
            try:
                table.put_item(
                    Item={
                        "imageId": image_id,
                        "fileName": key.split("/")[-1],
                        "status": "PROCESSING",
                        "originalKey": key,
                        "uploadedAt": datetime.now(
                            timezone.utc
                        ).isoformat()
                    },
                    ConditionExpression="attribute_not_exists(imageId)"
                )

            except ClientError as error:

                code = error.response["Error"]["Code"]

                if code == "ConditionalCheckFailedException":
                    print("Duplicate image event:", image_id)
                else:
                    raise

            # Start Step Functions execution
            try:

                stepfunctions.start_execution(
                    stateMachineArn=STATE_MACHINE_ARN,
                    name=image_id,
                    input=json.dumps(execution_input)
                )

                print("Workflow started:", image_id)

            except ClientError as error:

                code = error.response["Error"]["Code"]

                if code == "ExecutionAlreadyExists":
                    print("Duplicate execution ignored:", image_id)
                else:
                    raise

    return {
        "statusCode": 200,
        "body": "Image processing workflow triggered"
    }

```

#### E. Test note

This Lambda expects an SQS event whose `Records[].body` contains an S3 event notification. The most reliable end-to-end test is to upload an image into `uploads/` after configuring the SQS event source mapping in Section 9. A direct Lambda test must use the SQS wrapper format, not a raw S3 event.

---

### 7.4 Lambda: `ProcessImage`

**Purpose:** Downloads the original image and watermark logo from S3, validates the image, creates a 300×300-bounded thumbnail, overlays the Kimo logo, and writes both outputs back to S3.

#### A. Create its IAM execution role

1. Open **IAM → Roles → Create role**.
2. Trusted entity: **AWS service**; use case: **Lambda**.
3. Attach `AWSLambdaBasicExecutionRole`.
4. Role name: `ImageFlow-ProcessImage-Role`.
5. Create the role.
6. Open it → **Add permissions → Create inline policy → JSON**.
7. Paste the following policy, replacing `YOUR_BUCKET_NAME`:

```json
{
  "Version": "2012-10-17",
  "Statement": [
    {
      "Sid": "ReadOriginalImagesAndWatermarkLogo",
      "Effect": "Allow",
      "Action": ["s3:GetObject"],
      "Resource": [
        "arn:aws:s3:::YOUR_BUCKET_NAME/uploads/*",
        "arn:aws:s3:::YOUR_BUCKET_NAME/assets/kimo-watermark-logo.png"
      ]
    },
    {
      "Sid": "WriteProcessedImages",
      "Effect": "Allow",
      "Action": ["s3:PutObject"],
      "Resource": [
        "arn:aws:s3:::YOUR_BUCKET_NAME/thumbnails/*",
        "arn:aws:s3:::YOUR_BUCKET_NAME/watermarked/*"
      ]
    }
  ]
}
```

8. Name the policy `ProcessImage-S3-ReadAndWrite` and create it.

#### B. Create the Lambda function

1. Open **Lambda → Functions → Create function**.
2. Select **Author from scratch**.
3. Function name: `ProcessImage`.
4. Runtime: Python 3.14 (or the compatible runtime selected for the project).
5. Architecture: `x86_64`.
6. Choose **Use an existing role** → `ImageFlow-ProcessImage-Role`.
7. Create the function.
8. In **Code → lambda_function.py**, replace all contents with the code below.
9. Select **Deploy**.

#### C. Configure the function

- Memory: `1024 MB` recommended as an initial setting for image processing.
- Timeout: `60 seconds` as an initial setting; increase if large images require it.
- No environment variables are required by this source code. The bucket and logo key arrive through the Step Functions input and the constant `LOGO_KEY`.

#### D. Add the Pillow dependency

The Lambda code imports `PIL`, which is provided by Pillow. Pillow is not part of the standard Python runtime.

**Recommended beginner approach — create a Lambda Layer ZIP compatible with the selected runtime and architecture:**

1. Use an Amazon Linux-compatible build environment matching the Lambda Python runtime and `x86_64` architecture. A local Windows-built Pillow package may not work in Lambda because native binary wheels must match the Lambda Linux environment.
2. In that build environment, create a folder named `python`.
3. Install Pillow into that folder, for example:
   `python -m pip install --only-binary=:all: --target python Pillow`
4. Zip the contents so that `python/` is at the ZIP root (not nested inside another folder).
5. In AWS Lambda, open **Layers → Create layer**.
6. Name it `ImageFlow-Pillow-Layer`.
7. Upload the ZIP, select the compatible Python runtime and `x86_64` architecture, then create the layer.
8. Open `ProcessImage` → **Code → Add a layer → Custom layers**.
9. Select `ImageFlow-Pillow-Layer` and its version, then Add.
10. Confirm that the layer ZIP contains `python/PIL/` and `python/Pillow-*.dist-info/`.

If you already have a tested Pillow layer, use that layer instead.

#### E. Code

```python
import boto3
import io
import os

from PIL import Image, UnidentifiedImageError

s3 = boto3.client("s3")

MAX_PIXELS = 25_000_000
LOGO_KEY = "assets/kimo-watermark-logo.png"


def lambda_handler(event, context):

    bucket = event["bucket"]
    original_key = event["key"]

    if not original_key.startswith("uploads/"):
        raise ValueError("Image must be inside uploads/")

    # 1. Download original image
    response = s3.get_object(
        Bucket=bucket,
        Key=original_key
    )

    image_bytes = response["Body"].read()

    # 2. Validate image
    try:
        image = Image.open(io.BytesIO(image_bytes))
        image.verify()

        image = Image.open(io.BytesIO(image_bytes))
        image.load()

    except (UnidentifiedImageError, OSError):
        raise ValueError("Invalid or corrupted image")

    if image.format not in ["JPEG", "PNG", "WEBP"]:
        raise ValueError("Unsupported image format")

    if image.width * image.height > MAX_PIXELS:
        raise ValueError("Image dimensions are too large")

    image = image.convert("RGB")

    file_name = original_key.split("/")[-1]
    base_name = os.path.splitext(file_name)[0]

    # 3. Create thumbnail
    thumbnail = image.copy()
    thumbnail.thumbnail((300, 300))

    thumbnail_buffer = io.BytesIO()

    thumbnail.save(
        thumbnail_buffer,
        format="JPEG",
        quality=85
    )

    thumbnail_key = f"thumbnails/{base_name}.jpg"

    s3.put_object(
        Bucket=bucket,
        Key=thumbnail_key,
        Body=thumbnail_buffer.getvalue(),
        ContentType="image/jpeg"
    )

    # 4. Create watermarked image
    watermarked = image.convert("RGBA")

    # Download Kimo logo from S3
    logo_response = s3.get_object(
        Bucket=bucket,
        Key=LOGO_KEY
    )

    logo_bytes = logo_response["Body"].read()

    logo = Image.open(
        io.BytesIO(logo_bytes)
    ).convert("RGBA")

    # Calculate logo size based on original image width
    target_width = min(
        int(watermarked.width * 0.28),
        420
    )

    target_width = max(
        70,
        target_width
    )

    target_height = int(
        logo.height * (target_width / logo.width)
    )

    logo = logo.resize(
        (target_width, target_height),
        Image.Resampling.LANCZOS
    )

    # Slight transparency for professional watermark appearance
    alpha = logo.getchannel("A")

    alpha = alpha.point(
        lambda value: int(value * 0.90)
    )

    logo.putalpha(alpha)

    # Position: bottom-right
    margin = max(
        15,
        int(watermarked.width * 0.025)
    )

    x = watermarked.width - logo.width - margin
    y = watermarked.height - logo.height - margin

    x = max(0, x)
    y = max(0, y)

    # Apply logo directly to the image
    watermarked.alpha_composite(
        logo,
        (x, y)
    )

    # 5. Save final image
    watermarked_buffer = io.BytesIO()

    watermarked.convert("RGB").save(
        watermarked_buffer,
        format="JPEG",
        quality=92,
        optimize=True
    )

    watermarked_key = f"watermarked/{base_name}.jpg"

    s3.put_object(
        Bucket=bucket,
        Key=watermarked_key,
        Body=watermarked_buffer.getvalue(),
        ContentType="image/jpeg"
    )

    # 6. Return processing result
    return {
        "fileName": file_name,
        "originalKey": original_key,
        "thumbnailKey": thumbnail_key,
        "watermarkedKey": watermarked_key,
        "width": image.width,
        "height": image.height,
        "status": "COMPLETED"
    }

```

#### F. Test

The Step Functions state machine invokes this Lambda with an event containing `imageId`, `bucket`, and `key`. For a direct test, use a real uploaded object:

```json
{
  "imageId": "manual-test-image-id",
  "bucket": "YOUR_BUCKET_NAME",
  "key": "uploads/REPLACE_WITH_REAL_IMAGE.jpg"
}
```

Expected result: the Lambda returns `thumbnailKey`, `watermarkedKey`, dimensions, original key, and filename. Confirm that both output objects exist in their S3 prefixes.

![ProcessImage Lambda function](images/lambda-process-image.jpg)

---

### 7.5 Lambda: `SaveImageMetadata`

**Purpose:** Receives the `imageId` and `processingResult` from Step Functions, then writes the final `COMPLETED` record to DynamoDB.

#### A. Create its IAM execution role

1. Open **IAM → Roles → Create role**.
2. Trusted entity: **AWS service**; use case: **Lambda**.
3. Attach `AWSLambdaBasicExecutionRole`.
4. Role name: `ImageFlow-SaveImageMetadata-Role`.
5. Create the role.
6. Open it → **Add permissions → Create inline policy → JSON**.
7. Paste the policy below, replacing `YOUR_ACCOUNT_ID`:

```json
{
  "Version": "2012-10-17",
  "Statement": [
    {
      "Sid": "WriteImageMetadata",
      "Effect": "Allow",
      "Action": ["dynamodb:PutItem"],
      "Resource": "arn:aws:dynamodb:eu-west-1:YOUR_ACCOUNT_ID:table/ImageMetadata"
    }
  ]
}
```

8. Name the policy `SaveImageMetadata-DynamoDB-Put` and create it.

#### B. Create the Lambda function

1. Open **Lambda → Functions → Create function**.
2. Select **Author from scratch**.
3. Function name: `SaveImageMetadata`.
4. Runtime: Python 3.14 (or the compatible runtime selected for the project).
5. Architecture: `x86_64`.
6. Choose **Use an existing role** → `ImageFlow-SaveImageMetadata-Role`.
7. Create the function.
8. In **Code → lambda_function.py**, replace the contents with the code below.
9. Select **Deploy**.

#### C. Configure the function

- Memory: `128 MB`
- Timeout: `15 seconds`
- Environment variable: `TABLE_NAME` = `ImageMetadata`

#### D. Code

```python

import boto3
import os
from datetime import datetime, timezone

dynamodb = boto3.resource("dynamodb")

table = dynamodb.Table(os.environ["TABLE_NAME"])

def lambda_handler(event, context):

    image_id = event["imageId"]
    result = event["processingResult"]

    item = {
        "imageId": image_id,
        "fileName": result["fileName"],
        "originalKey": result["originalKey"],
        "thumbnailKey": result["thumbnailKey"],
        "watermarkedKey": result["watermarkedKey"],
        "width": result["width"],
        "height": result["height"],
        "status": "COMPLETED",
        "processedAt": datetime.now(timezone.utc).isoformat()
    }

    table.put_item(Item=item)

    print("Metadata saved:", image_id)

    return {
        "imageId": image_id,
        "status": "COMPLETED",
        "fileName": result["fileName"]
    }
```

#### E. Test

This function expects both an `imageId` and a `processingResult`. Use output values from a successful `ProcessImage` run:

```json
{
  "imageId": "manual-test-image-id",
  "processingResult": {
    "fileName": "sample.jpg",
    "originalKey": "uploads/sample.jpg",
    "thumbnailKey": "thumbnails/sample.jpg",
    "watermarkedKey": "watermarked/sample.jpg",
    "width": 1200,
    "height": 800,
    "status": "COMPLETED"
  }
}
```

Expected result: `status: COMPLETED` and a new/updated item in the `ImageMetadata` table. The sample keys are illustrative; use keys that exist if validating the complete pipeline.

![SaveImageMetadata Lambda function](images/lambda-save-image-metadata.jpg)

![Example COMPLETED item stored in the ImageMetadata table](images/dynamodb-item.jpg)

---

### 7.6 Lambda: `MarkImageFailed`

**Purpose:** Handles a processing error from the Step Functions Catch path and updates the existing DynamoDB record to `FAILED`, including the error message and failure timestamp.

#### A. Create its IAM execution role

1. Open **IAM → Roles → Create role**.
2. Trusted entity: **AWS service**; use case: **Lambda**.
3. Attach `AWSLambdaBasicExecutionRole`.
4. Role name: `ImageFlow-MarkImageFailed-Role`.
5. Create the role.
6. Open it → **Add permissions → Create inline policy → JSON**.
7. Paste this policy, replacing `YOUR_ACCOUNT_ID`:

```json
{
  "Version": "2012-10-17",
  "Statement": [
    {
      "Sid": "UpdateImageMetadata",
      "Effect": "Allow",
      "Action": ["dynamodb:UpdateItem"],
      "Resource": "arn:aws:dynamodb:eu-west-1:YOUR_ACCOUNT_ID:table/ImageMetadata"
    }
  ]
}
```

8. Name the policy `MarkImageFailed-DynamoDB-Update` and create it.

#### B. Create the Lambda function

1. Open **Lambda → Functions → Create function**.
2. Select **Author from scratch**.
3. Function name: `MarkImageFailed`.
4. Runtime: Python 3.14 (or the compatible runtime selected for the project).
5. Architecture: `x86_64`.
6. Choose **Use an existing role** → `ImageFlow-MarkImageFailed-Role`.
7. Create the function.
8. In **Code → lambda_function.py**, replace the contents with the code below.
9. Select **Deploy**.

#### C. Configure the function

- Memory: `128 MB`
- Timeout: `15 seconds`
- Environment variable: `TABLE_NAME` = `ImageMetadata`

#### D. Code

```python

import json
import os
import boto3
from datetime import datetime, timezone

dynamodb = boto3.resource("dynamodb")

TABLE_NAME = os.environ["TABLE_NAME"]
table = dynamodb.Table(TABLE_NAME)


def lambda_handler(event, context):

    image_id = event.get("imageId")
    error = event.get("error", "Unknown error")

    if not image_id:
        raise ValueError("imageId is required")

    if isinstance(error, dict):
        error = json.dumps(error)

    table.update_item(
        Key={
            "imageId": image_id
        },
        UpdateExpression="""
            SET #status = :status,
                errorMessage = :error,
                failedAt = :failedAt
        """,
        ExpressionAttributeNames={
            "#status": "status"
        },
        ExpressionAttributeValues={
            ":status": "FAILED",
            ":error": str(error)[:1000],
            ":failedAt": datetime.now(timezone.utc).isoformat()
        },
        ConditionExpression="attribute_exists(imageId)"
    )

    return {
        "statusCode": 200,
        "imageId": image_id,
        "status": "FAILED"
    }
```

#### E. Test

```json
{
  "imageId": "an-existing-image-id",
  "error": "Manual failure test"
}
```

Expected result: the function returns `status: FAILED` and the existing DynamoDB item is updated. The code has a condition requiring the item to exist, so a test using a nonexistent ID will fail with `ConditionalCheckFailedException`. This is expected.

![MarkImageFailed Lambda function](images/lambda-mark-image-failed.jpg)

---

## 8. Create the Step Functions state machine

Create this after all six Lambda functions exist. The state machine calls three functions: `ProcessImage`, `SaveImageMetadata`, and `MarkImageFailed`.

### 8.1 Understand the workflow

1. `StartImageProcessing` creates the initial DynamoDB record with status `PROCESSING`.
2. It starts the `ImageProcessingWorkflow` execution with this input:
   ```json
   {
     "imageId": "generated-id",
     "bucket": "your-bucket",
     "key": "uploads/your-image.jpg"
   }
   ```
3. `ProcessImage` downloads and validates the image, creates the thumbnail and watermarked image, and returns their keys and dimensions.
4. Step Functions stores the Lambda result under `processingResult`.
5. `SaveImageMetadata` receives `imageId` and `processingResult`, then writes the final `COMPLETED` record.
6. If `ProcessImage` or `SaveImageMetadata` fails, the Catch path invokes `MarkImageFailed`.

### 8.2 Create the state machine

1. Open **AWS Console → Step Functions**.
2. Select **State machines → Create state machine**.
3. Choose the option to author the workflow in code / JSON.
4. Select **Standard** workflow type.
5. Paste the full contents of `backend/stepfunctions/ImageProcessingWorkflow.asl.json` from this repository into the definition editor.
6. Select **Next**.
7. State machine name: `ImageProcessingWorkflow`.
8. For execution permissions, choose **Create a new role** if you do not already have a suitable Step Functions role.
9. Create the state machine.
10. Copy the State machine ARN. It is needed in the `StartImageProcessing` environment variables and IAM role.

**Important:** The definition references Lambda function names exactly as `ProcessImage`, `SaveImageMetadata`, and `MarkImageFailed`. If you use different function names, update the `FunctionName` values in the ASL definition before creating the state machine.

![ImageProcessingWorkflow state machine](images/stepfunctions-state-machine.jpg)

### 8.3 Add Lambda invoke permissions to the Step Functions execution role

The state machine's execution role is different from the Lambda execution roles. It needs permission to invoke the three workflow Lambdas.

1. Open **IAM → Roles**.
2. Open the role selected/created for `ImageProcessingWorkflow`.
3. Select **Add permissions → Create inline policy → JSON**.
4. Paste this policy, replacing `YOUR_ACCOUNT_ID`:

```json
{
  "Version": "2012-10-17",
  "Statement": [
    {
      "Sid": "InvokeImageWorkflowLambdas",
      "Effect": "Allow",
      "Action": ["lambda:InvokeFunction"],
      "Resource": [
        "arn:aws:lambda:eu-west-1:YOUR_ACCOUNT_ID:function:ProcessImage",
        "arn:aws:lambda:eu-west-1:YOUR_ACCOUNT_ID:function:SaveImageMetadata",
        "arn:aws:lambda:eu-west-1:YOUR_ACCOUNT_ID:function:MarkImageFailed"
      ]
    }
  ]
}
```

5. Name it `ImageProcessingWorkflow-InvokeLambdas` and save.

### 8.4 Configure StartImageProcessing with the state machine ARN

1. Open **Lambda → Functions → StartImageProcessing**.
2. Open **Configuration → Environment variables → Edit**.
3. Set:
   - `TABLE_NAME` = `ImageMetadata`
   - `STATE_MACHINE_ARN` = the full ARN copied in Step 8.2.
4. Save.

Also confirm that the inline policy attached to `ImageFlow-StartImageProcessing-Role` includes `states:StartExecution` on this exact state machine ARN. If your state machine ARN differs from the example, update the policy's Resource value.

### 8.5 Test the state machine manually

1. Open **Step Functions → ImageProcessingWorkflow**.
2. Select **Start execution**.
3. Use a real image object already uploaded under `uploads/` and a unique image ID:

```json
{
  "imageId": "manual-test-image-id",
  "bucket": "YOUR_BUCKET_NAME",
  "key": "uploads/REPLACE_WITH_REAL_IMAGE.jpg"
}
```

4. Start the execution.
5. Expected successful path: `ProcessImage` → `SaveImageMetadata` → `Succeeded`.
6. Confirm that the two output images exist in S3 and that DynamoDB has a `COMPLETED` record for `manual-test-image-id`.

For a failure-path test, use an image key that does not exist but first create a DynamoDB item with the same `imageId` and `status=PROCESSING`; otherwise `MarkImageFailed` will fail its `attribute_exists(imageId)` condition.

**Execution results**

![Step Functions execution history](images/stepfunctions-executions.jpg)

![Successful execution (ProcessImage → SaveMetadata → NotifySuccess)](images/stepfunctions-success-graph.jpg)

![Failed execution handled by the MarkFailed → NotifyFailure path](images/stepfunctions-failure-graph.jpg)

---

## 9. Connect SQS to StartImageProcessing

This is the event source mapping that makes Lambda poll SQS. You do not write a polling loop in Python; the Lambda service polls the queue and invokes your function with SQS batches.

1. Open **Lambda → Functions → StartImageProcessing**.
2. Select **Configuration → Triggers → Add trigger**.
3. Choose **SQS**.
4. Select `image-processing-queue`.
5. Set Batch size to `1` for easier first-time debugging.
6. Keep the trigger enabled.
7. Select **Add**.
8. Confirm the SQS trigger appears on the function page and is enabled.

The role must have `AWSLambdaSQSQueueExecutionRole`, attached in Section 7.3. If the queue uses a customer-managed KMS key, additional KMS permissions may be required; this guide assumes the default SQS encryption configuration.

![StartImageProcessing with the SQS trigger attached](images/lambda-start-image-processing.jpg)

---

## 10. Create the SNS topic (optional)

The project resource list includes an SNS topic named `ImageProcessingNotifications`. The supplied Lambda code does not currently call SNS, so creating this topic alone will not send notifications.

1. Open **Amazon SNS → Topics → Create topic**.
2. Type: **Standard**.
3. Name: `ImageProcessingNotifications`.
4. Create the topic.
5. To receive email notifications, create a subscription:
   - Protocol: `Email`
   - Endpoint: your email address
6. Confirm the subscription from the confirmation email.

To make notifications operational, add an explicit `sns:Publish` permission to the Lambda that will publish and add `sns.publish()` logic. That code is not part of the supplied implementation and is intentionally not invented in this guide.

![SNS topic ImageProcessingNotifications with a confirmed email subscription](images/sns-topic.jpg)

![Email notification received after an image was processed](images/sns-email-notification.jpg)

---

## 11. Create API Gateway HTTP API

The API exposes the two frontend endpoints.

### 11.1 Create the API

1. Open **API Gateway → Create API**.
2. Under **HTTP API**, select **Build**.
3. Add an integration:
   - Integration type: **Lambda**
   - Lambda function: `GenerateUploadURL`
4. Add route:
   - Method: `POST`
   - Resource path: `/upload-url`
   - Integration: `GenerateUploadURL`
5. Add a second Lambda integration for `GetImageStatus`.
6. Add route:
   - Method: `GET`
   - Resource path: `/images`
   - Integration: `GetImageStatus`
7. API name: `ImageFlowAPI`.
8. Create the API.
9. Configure the `$default` stage with Auto-deploy enabled, or deploy to the stage you intend to use.
10. Copy the Invoke URL. The existing project API URL was:
    `https://385jru5lzk.execute-api.eu-west-1.amazonaws.com`
    A newly created API will have a different URL.

### 11.2 Configure API CORS

1. Open the HTTP API.
2. Select **CORS → Configure**.
3. Allowed origins:
   - `http://127.0.0.1:5500`
   - `http://localhost:5500`
   - `https://YOUR_FRONTEND_CLOUDFRONT_DOMAIN`
4. Allowed methods: `GET`, `POST`, `OPTIONS`.
5. Allowed headers: `content-type`.
6. Save the CORS configuration.
7. If using `$default`, confirm Auto-deploy is enabled so the changes are deployed.

### 11.3 Confirm Lambda invocation permissions

When adding Lambda integrations through the API Gateway console, API Gateway usually adds the Lambda resource-based permission automatically. If you see an invocation permission error, open each Lambda's **Configuration → Permissions** and confirm API Gateway is allowed to invoke it. Do not grant public invocation directly to the Lambda.

### 11.4 Frontend API URL

Update the API base URL in `ImageFlow-Frontend/script.js` to the Invoke URL of your API. Do not include a route path in the base URL if the JavaScript appends `/upload-url` and `/images` itself.

---

## 12. Host the frontend with S3 and CloudFront

The HTML, CSS, and JavaScript files are included under `ImageFlow-Frontend/`. This section covers hosting and connecting the files, not rewriting the website.

### 12.1 Create a separate frontend bucket

1. Open **S3 → Create bucket**.
2. Choose a globally unique name such as `imageflow-frontend-YOUR_UNIQUE_SUFFIX`.
3. Select `eu-west-1`.
4. Keep **Block all public access** enabled.
5. Create the bucket.
6. Upload `index.html`, `style.css`, and `script.js` from `ImageFlow-Frontend/` to the bucket root.

![Frontend S3 bucket with index.html, script.js and style.css](images/s3-frontend-bucket.jpg)

### 12.2 Create a CloudFront distribution for the frontend

1. Open **CloudFront → Create distribution**.
2. Origin domain: select the frontend S3 bucket.
3. Use the recommended **Origin Access Control (OAC)** setup.
4. Viewer protocol policy: **Redirect HTTP to HTTPS**.
5. Default root object: `index.html`.
6. Create the distribution.
7. Update the S3 bucket policy as prompted by CloudFront so only the distribution can read the bucket.
8. Wait until the distribution status is **Deployed**.
9. Copy the CloudFront domain and add it to the S3 and API Gateway CORS allow-origin lists.

If you also want CloudFront URLs for private image objects, create a **second** CloudFront distribution with the image bucket as its origin and a separate OAC, then configure the bucket policy accordingly. A separate image distribution is not needed if the frontend obtains images through another secure delivery method. Do not make the image bucket public to avoid setting up CloudFront.

![CloudFront distribution for the frontend (ImageFlow-Frontend)](images/cloudfront-frontend.jpg)

![CloudFront distribution for the processed images (cdn-image)](images/cloudfront-images-cdn.jpg)

### 12.3 Update frontend configuration and invalidate cache

1. Open `ImageFlow-Frontend/script.js`.
2. Set the API base URL to your API Gateway Invoke URL.
3. Set the image CloudFront base URL if the script uses one for output images.
4. Save and upload the updated files to the frontend bucket.
5. In CloudFront, create an invalidation for `/*` if the old frontend version remains cached.
6. Open the CloudFront domain in a browser and test an upload.

---

## 13. End-to-end test

Perform these checks in order:

1. Open the deployed frontend.
2. Select a supported image (`JPEG`, `PNG`, or `WEBP`).
3. Select Upload.
4. The browser calls `POST /upload-url`.
5. `GenerateUploadURL` returns a presigned URL and an object key such as `uploads/<uuid>.jpg`.
6. The browser sends a `PUT` request to that URL.
7. Confirm the original image appears in S3 under `uploads/`.
8. Confirm an S3 event appears in the SQS main queue.
9. Confirm the SQS event source mapping invokes `StartImageProcessing`.
10. Confirm a Step Functions execution starts in `ImageProcessingWorkflow`.
11. Confirm `ProcessImage` creates objects under `thumbnails/` and `watermarked/`.
12. Confirm `SaveImageMetadata` writes `COMPLETED` in DynamoDB.
13. Confirm the frontend polls `GET /images?objectKey=<original-object-key>` and displays the final status and outputs.

### Expected data flow

- The `GenerateUploadURL` function creates its own UUID for the object key.
- `StartImageProcessing` creates a different `imageId` by hashing the bucket, object key, and S3 event sequencer.
- Therefore, the frontend should look up processing status by `objectKey` / `originalKey`, not assume that the UUID returned by `GenerateUploadURL` is the same as the DynamoDB `imageId`.

---

## 14. Troubleshooting

| Symptom                                              | Likely cause                                                | What to check                                                                 |
| ---------------------------------------------------- | ----------------------------------------------------------- | ----------------------------------------------------------------------------- |
| S3 cannot send to SQS                                | Queue resource policy missing/wrong                         | Queue ARN, bucket ARN, account ID, `sqs:SendMessage`                          |
| SQS messages are not consumed                        | Event source mapping disabled or role lacks SQS permissions | `StartImageProcessing` trigger and `AWSLambdaSQSQueueExecutionRole`           |
| Step Functions does not start                        | Wrong environment variable or IAM permission                | `STATE_MACHINE_ARN`, `states:StartExecution`, state machine ARN               |
| `ProcessImage` cannot read original                  | Missing S3 read permission or wrong key                     | `s3:GetObject` on `uploads/*`                                                 |
| `ProcessImage` cannot read logo                      | Missing permission or incorrect logo key                    | `s3:GetObject` on `assets/kimo-watermark-logo.png`; check object key spelling |
| `ProcessImage` reports `No module named PIL`         | Pillow layer missing or incompatible                        | Layer version, Python runtime, architecture, ZIP folder layout                |
| `ProcessImage` cannot write output                   | Missing S3 write permission                                 | `s3:PutObject` on `thumbnails/*` and `watermarked/*`                          |
| `Decimal is not JSON serializable`                   | DynamoDB Decimal not converted                              | Use the supplied `GetImageStatus` code with `decimal_default`                 |
| `ConditionalCheckFailedException` in MarkImageFailed | No metadata item exists for the supplied `imageId`          | The code intentionally updates only an existing item                          |
| Browser CORS error                                   | Frontend origin/method/header missing                       | S3 CORS and API Gateway CORS; include the exact CloudFront origin             |
| API returns 404                                      | Wrong route, stage, or base URL                             | Confirm `$default` stage and exact route paths                                |
| Frontend still shows old code                        | CloudFront cached objects                                   | Upload updated files and invalidate `/*`                                      |

Use **CloudWatch → Log groups → `/aws/lambda/<FunctionName>`** to inspect each Lambda's logs. Use the Step Functions execution visual graph to identify which state failed.

---

## 15. Repository structure

```text
ImageFlow/
├── README.md
├── assets/
│   └── kimo-watermark-logo.png
├── images/                     # README screenshots
│   ├── frontend-home.jpg
│   ├── frontend-upload.jpg
│   ├── frontend-results.jpg
│   ├── s3-source-bucket.jpg
│   ├── s3-frontend-bucket.jpg
│   ├── cloudfront-images-cdn.jpg
│   ├── cloudfront-frontend.jpg
│   ├── sqs-dlq.jpg
│   ├── sqs-main-queue.jpg
│   ├── sns-topic.jpg
│   ├── sns-email-notification.jpg
│   ├── dynamodb-table.jpg
│   ├── dynamodb-item.jpg
│   ├── stepfunctions-state-machine.jpg
│   ├── stepfunctions-executions.jpg
│   ├── stepfunctions-success-graph.jpg
│   ├── stepfunctions-failure-graph.jpg
│   ├── lambda-functions-list.jpg
│   ├── lambda-start-image-processing.jpg
│   ├── lambda-save-image-metadata.jpg
│   ├── lambda-generate-upload-url.jpg
│   ├── lambda-process-image.jpg
│   ├── lambda-get-image-status.jpg
│   └── lambda-mark-image-failed.jpg
├── ImageFlow-Frontend/
│   ├── index.html
│   ├── style.css
│   └── script.js
└── backend/
    ├── lambda/
    │   ├── GenerateUploadURL/
    │   │   └── lambda_function.py
    │   ├── GetImageStatus/
    │   │   └── lambda_function.py
    │   ├── StartImageProcessing/
    │   │   └── lambda_function.py
    │   ├── ProcessImage/
    │   │   └── lambda_function.py
    │   ├── SaveImageMetadata/
    │   │   └── lambda_function.py
    │   └── MarkImageFailed/
    │       └── lambda_function.py
    └── stepfunctions/
        └── ImageProcessingWorkflow.asl.json
```

The IAM permissions are documented inside each Lambda's setup section above, rather than collected into a separate permissions-only chapter.

## 17. Final deployment checklist

- [ ] S3 bucket created and public access blocked.
- [ ] `uploads/`, `thumbnails/`, `watermarked/`, and `assets/` prefixes exist.
- [ ] Watermark logo uploaded to the exact key.
- [ ] S3 CORS includes the deployed frontend origin.
- [ ] DynamoDB `ImageMetadata` table created with `imageId` String partition key.
- [ ] Main SQS queue and DLQ created.
- [ ] SQS resource policy allows the S3 bucket to send messages.
- [ ] S3 event notification targets the main queue and uses `uploads/` prefix.
- [ ] Each Lambda has its own execution role and only its required permissions.
- [ ] Pillow layer attached to `ProcessImage`.
- [ ] `ImageProcessingWorkflow` created from the repository ASL JSON.
- [ ] Step Functions execution role can invoke the three workflow Lambdas.
- [ ] `StartImageProcessing` has the correct `STATE_MACHINE_ARN` and `TABLE_NAME`.
- [ ] SQS event source mapping is enabled on `StartImageProcessing`.
- [ ] API Gateway routes and CORS are configured.
- [ ] Frontend API URL and CloudFront domain are correct.
- [ ] End-to-end upload reaches `COMPLETED` in DynamoDB.
- [ ] Thumbnail and watermarked output objects exist in S3.

## 18. Important implementation notes

1. The S3 event notification is filtered to `uploads/` so that output objects do not recursively trigger processing.
2. SQS polling is performed by the Lambda event source mapping; no custom polling loop is required in the function code.
3. The `StartImageProcessing` function uses the S3 event sequencer as part of its deterministic hash-based `imageId`. Duplicate S3 events are guarded by DynamoDB conditional put and Step Functions execution naming.
4. `GetImageStatus` uses a DynamoDB Scan filtered by `originalKey`. This is acceptable for a small demonstration, but a production design should consider a secondary index keyed by `originalKey` to avoid scanning the table.
5. `GenerateUploadURL` and `StartImageProcessing` generate different identifiers. The frontend should use the S3 `objectKey` to look up the processing record.
6. The Step Functions ASL definition is supplied as a repository definition compatible with the Lambda contracts, not an export of the live state machine.
7. The current supplied code creates and stores outputs and metadata. It does not include an SNS publish operation.
