from app.controller.video_metadata_controller import create_metadata
from app.core.rate_limit import limiter
from app.utils.router_config import create_router

router = create_router(prefix="/videos/{video_id}", tags=["Videos"])
router.add_api_route("/metadata", limiter.limit("20/hour")(create_metadata), methods=["POST"])
