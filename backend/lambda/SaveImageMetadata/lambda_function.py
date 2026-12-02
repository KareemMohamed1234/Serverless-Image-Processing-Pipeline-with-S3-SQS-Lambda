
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