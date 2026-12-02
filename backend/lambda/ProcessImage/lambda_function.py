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
