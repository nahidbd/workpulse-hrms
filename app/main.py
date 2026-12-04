"""FastAPI application entrypoint for WorkPulse HRMS."""

from contextlib import asynccontextmanager
from pathlib import Path

from fastapi import FastAPI, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import HTMLResponse
from fastapi.staticfiles import StaticFiles
from fastapi.templating import Jinja2Templates

from app import __version__
from app.config import settings
from app.database import SessionLocal, init_db
from app.routers import attendance, auth, dashboard, departments, employees, leaves, payroll
from app.seed import seed_demo_data

BASE_DIR = Path(__file__).resolve().parent
templates = Jinja2Templates(directory=str(BASE_DIR / "templates"))


@asynccontextmanager
async def lifespan(_app: FastAPI):
    init_db()
    if settings.seed_demo_data:
        db = SessionLocal()
        try:
            seed_demo_data(db)
        finally:
            db.close()
    yield


def create_app() -> FastAPI:
    app = FastAPI(
        title=settings.app_name,
        version=__version__,
        description=(
            "Python-based Attendance, Leave Management, Payroll, "
            "Department, and Employee Management System."
        ),
        lifespan=lifespan,
    )

    app.add_middleware(
        CORSMiddleware,
        allow_origins=["*"],
        allow_credentials=True,
        allow_methods=["*"],
        allow_headers=["*"],
    )

    app.mount("/static", StaticFiles(directory=str(BASE_DIR / "static")), name="static")

    # API routers
    app.include_router(auth.router)
    app.include_router(dashboard.router)
    app.include_router(departments.router)
    app.include_router(employees.router)
    app.include_router(attendance.router)
    app.include_router(leaves.router)
    app.include_router(payroll.router)

    @app.get("/health", tags=["Health"])
    def health_check():
        return {"status": "healthy", "service": settings.app_name, "version": __version__}

    @app.get("/", response_class=HTMLResponse, include_in_schema=False)
    def serve_dashboard(request: Request):
        return templates.TemplateResponse(
            request=request,
            name="index.html",
            context={"app_name": settings.app_name, "version": __version__},
        )

    return app


app = create_app()
