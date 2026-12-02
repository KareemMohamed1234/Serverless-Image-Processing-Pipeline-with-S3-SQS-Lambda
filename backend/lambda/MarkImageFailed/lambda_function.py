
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