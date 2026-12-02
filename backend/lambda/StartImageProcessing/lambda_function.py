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
