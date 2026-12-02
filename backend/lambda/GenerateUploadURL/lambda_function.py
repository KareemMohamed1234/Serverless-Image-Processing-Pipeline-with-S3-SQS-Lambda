import json

def lambda_handler(event, context):
    # TODO implement
    return {
        'statusCode': 200,
        'body': json.dumps('Hello from Lambda!')
    }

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
