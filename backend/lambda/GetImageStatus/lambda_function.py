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
